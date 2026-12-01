import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, invalidate, useApi } from '../api';
import { useApp, useAuth } from '../state';
import { Card, EntityChip, EntityPicker, Loading, Unavailable } from '../components/common';
import { AddToNote, ChangeRow } from '../components/alertBits';
import { ago } from '../format';

const IMPORTANCE_HELP = 'Importance runs from 1 (minor) to 10 (major). Each source sets it the same way everywhere: e.g. a corroborated story 5–8, a national election result 9, a G7 central-bank rate change 9, a US CPI release 9.';
const fmtWhen = (s?: string | null) => (s ? new Date(s).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');

export function AlertsPage() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'rules' ? 'rules' : 'inbox';
  if (user === null) return <div className="page"><Card title="Alerts"><p>Alerts are private to your account. <Link to="/login">Sign in or create an account</Link> to set them up.</p></Card></div>;
  return (
    <div className="page wide">
      <div className="row wrap" style={{ alignItems: 'baseline', gap: 12 }}>
        <h1>Alerts</h1>
        <div className="seg" role="tablist">{[['inbox', 'Inbox'], ['rules', 'Rules']].map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setParams(k === 'rules' ? { tab: 'rules' } : {})}>{l}</button>)}</div>
      </div>
      <p className="small muted" style={{ maxWidth: 900, marginTop: 0 }}>The terminal records every notable change it detects — corroborated news, leadership and election changes, conflict escalations, price, currency and yield moves, policy-rate decisions, economic data releases, sanctions designations, tariff actions, summit or vote days, and data sources that stop. Rules decide which ones reach you: by entity, watchlist, your notes, your positions, a place on the map, or every change of the kinds you pick. One rule is there from the start: “Data sources and deliveries”. {IMPORTANCE_HELP}</p>
      {tab === 'inbox' ? <Inbox /> : <Rules />}
    </div>
  );
}

function Inbox() {
  const [unread, setUnread] = useState(false);
  const [kind, setKind] = useState('');
  const [params] = useSearchParams();
  const place = params.get('place') || '';
  const { data, loading, error, reload } = useApi<any>(`/alerts?limit=200${unread ? '&unread=1' : ''}${kind ? `&kind=${kind}` : ''}${place ? `&place=${encodeURIComponent(place)}` : ''}`, 15_000);
  const { select, setMap } = useApp();
  const nav = useNavigate();
  const markRead = async (ids: string[] | 'all') => { await api('/alerts/read', { body: ids === 'all' ? { all: true } : { ids } }); reload(); invalidate('/alerts/summary'); };
  const groups = useMemo(() => {
    const m = new Map<string, any[]>();
    for (const a of data?.alerts || []) { const d = a.createdAt.slice(0, 10); (m.get(d) || m.set(d, []).get(d)!).push(a); }
    return [...m];
  }, [data]);
  return (
    <>
      <div className="toolbar">
        <label className="small"><input type="checkbox" checked={unread} onChange={(e) => setUnread(e.target.checked)} /> Unread only</label>
        <select className="input" value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Kind of change" style={{ maxWidth: 260 }}>
          <option value="">All kinds</option>
          {Object.entries<any>(data?.kinds || {}).map(([k, v]) => <option key={k} value={k}>{v.icon} {v.label}</option>)}
        </select>
        {place && <span className="chip">In this place only <Link to="/alerts" className="x" aria-label="Clear place filter">×</Link></span>}
        <span className="spacer" />
        <button className="btn sm" onClick={() => markRead('all')}>Mark all read</button>
        <button className="btn sm" onClick={() => { setMap({ fill: 'alerts' }); select(null); nav('/'); }} title="Countries shaded by unread alerts">◎ Map my alerts</button>
      </div>
      {loading && !data ? <Loading lines={6} /> : error ? <Unavailable>{error.message}</Unavailable> : !groups.length ? (
        <Card title="Inbox"><div className="small muted">No alerts{unread ? ' unread' : ''} yet. The rule “Data sources and deliveries” puts a note here when a data source stops or an alert cannot be delivered. Create more rules on the Rules tab, or press “🔔 Alert me” on a profile, a place on the map or a note. New changes are matched as they arrive; the terminal does not alert you about things that happened before a rule existed.</div></Card>
      ) : groups.map(([day, list]) => (
        <Card key={day} title={new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}>
          <div className="stack">{list.map((a: any) => (
            <div key={a.id} className={`alertItem${a.readAt ? '' : ' unread'}`}>
              <ChangeRow c={{ ...a.change, icon: a.icon, kindLabel: a.kindLabel, entities: a.entities }} actions={
                <div className="row wrap tiny" style={{ gap: 10, marginTop: 4 }}>
                  <span className="muted">{ago(a.createdAt)}</span>
                  {!a.readAt && <button className="linkish tiny" onClick={() => markRead([a.id])}>Mark read</button>}
                  <AddToNote alertId={a.id} />
                  {a.places?.[0] && <button className="linkish tiny" onClick={() => { select(a.places[0].id, { fly: true }); nav('/'); }}>Show on map</button>}
                  {a.entities?.[0] && <Link className="tiny" to={`/research?entity=${encodeURIComponent(a.entities[0].id)}`}>Your notes on {a.entities[0].name}</Link>}
                </div>} />
            </div>
          ))}</div>
        </Card>
      ))}
    </>
  );
}

/** One line on how a rule's alerts leave the terminal: the destination's last answer when it failed. */
function deliveryLine(r: any, d: any) {
  const base = r.config.browser !== false ? 'Inbox and desktop' : 'Inbox';
  if (!r.config.webhook) return { text: `${base} only`, warn: false };
  const to = `${base}, and ${r.config.webhook.format} (${d?.destination || 'destination'})`;
  if (!d) return { text: to, warn: false };
  const parts: string[] = [];
  let warn = false;
  if (d.failingSince) { warn = true; parts.push(`Failing since ${fmtWhen(d.failingSince)}${d.lastError ? `: ${d.lastError}` : ''}.${d.pending ? ` ${d.pending} waiting; next try ${fmtWhen(d.waitUntil || d.nextAttemptAt)}.` : ''}`); }
  else if (d.digestAt) parts.push(`Daily limit of ${d.dailyLimit} messages reached: the ${d.pending} waiting go in one digest at ${fmtWhen(d.digestAt)}.`);
  else if (d.pending) parts.push(`${d.pending} waiting to be sent${d.nextAttemptAt ? ` (next try ${fmtWhen(d.nextAttemptAt)})` : ''}.`);
  else if (d.lastSentAt) parts.push(`Last sent ${ago(d.lastSentAt)}${d.sent24h ? ` · ${d.sent24h} in the last 24 hours` : ''}.`);
  else parts.push('Nothing sent yet.');
  if (d.givenUp) { warn = true; parts.push(`${d.givenUp} given up after 24 hours of failures in the last 7 days${!d.failingSince && d.lastError ? ` (last answer: ${d.lastError})` : ''}.`); }
  return { text: `${to}. ${parts.join(' ')}`, warn };
}

function Rules() {
  const { data, loading, reload } = useApi<any[]>('/alerts/rules', 0);
  const deliveries = useApi<any>('/alerts/deliveries', 30_000);
  const kinds = useApi<any>('/alerts?limit=1');
  const [editing, setEditing] = useState<any | null>(null);
  if (editing) return <RuleEditor rule={editing} onDone={() => { setEditing(null); reload(); deliveries.reload(); invalidate('/alerts'); }} />;
  const byRule = new Map<string, any>((deliveries.data?.rules || []).map((d: any) => [d.ruleId, d]));
  const anyDestination = (data || []).some((r) => r.config.webhook?.url);
  return (
    <Card title="Your alert rules" actions={<button className="btn sm primary" onClick={() => setEditing({ name: '', config: { inside: true, browser: true } })}>＋ New rule</button>}>
      {data && !anyDestination && <div className="note-banner small" style={{ marginBottom: 10 }}>No phone or chat destination set: alerts stay in the inbox, and show as desktop notifications only while the terminal is open in a tab. To get them on your phone with the terminal closed, edit a rule and give it an ntfy topic under Delivery.</div>}
      {data && anyDestination && deliveries.data && !deliveries.data.publicUrl && <div className="tiny muted" style={{ marginBottom: 8 }}>Links in phone and chat messages open each change’s own source: this terminal has no public address (TERMINAL_PUBLIC_URL), so they cannot link to your inbox.</div>}
      {loading && !data ? <Loading /> : !data?.length ? <div className="small muted">No rules yet. “🔔 Alert me” on any profile, place or note creates one; or build one here.</div> : (
        <div className="stack" style={{ gap: 0 }}>{data.map((r) => {
          const line = deliveryLine(r, byRule.get(r.id));
          return (
            <div key={r.id} className="row wrap" style={{ gap: 10, padding: '10px 0', borderBottom: '1px solid var(--border)', alignItems: 'flex-start', opacity: r.enabled ? undefined : 0.6 }}>
              <div style={{ flex: '1 1 320px', minWidth: 0 }}>
                <div><strong>{r.name}</strong>{r.auto && <> <span className="badge accent">Added automatically</span></>}{!r.enabled && <> <span className="badge">Paused</span></>}</div>
                <div className="small">{describeWatch(r.config, kinds.data?.kinds)}</div>
                <div className="small muted">{r.config.anyOfKinds ? '' : `${r.config.kinds?.length ? kindNames(r.config.kinds, kinds.data?.kinds) : 'All kinds'} · `}importance {r.config.minImportance ?? 5} and up</div>
                <div className={`small${line.warn ? ' bad' : ''}`}>{line.warn && <span aria-hidden>⚠ </span>}{line.text}</div>
                {r.auto && <div className="tiny muted" style={{ marginTop: 2 }}>Added for you: at importance 5 and up, it puts here a data source that stops or freezes, alerts that cannot reach your phone or chat, and the data changes the terminal’s own checks record (a hand-kept schedule about to run out, a new IMF forecast, a country’s currency or income group changing). Recoveries are importance 3, below its minimum. Edit it to send these to your phone, or pause or delete it.</div>}
              </div>
              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                <button className="btn sm" onClick={async () => { await api(`/alerts/rules/${r.id}`, { method: 'PUT', body: { enabled: !r.enabled } }); reload(); }}>{r.enabled ? 'Pause' : 'Resume'}</button>
                <button className="btn sm" onClick={() => setEditing(r)}>Edit</button>
                <button className="btn sm danger" onClick={async () => { if (!confirm(`Delete “${r.name}”?`)) return; await api(`/alerts/rules/${r.id}`, { method: 'DELETE' }); reload(); }}>Delete</button>
              </div>
            </div>
          );
        })}</div>
      )}
    </Card>
  );
}

function kindNames(ks: string[], all?: Record<string, { label: string }>) { return ks.map((k) => all?.[k]?.label || k).join(', '); }
function describeWatch(c: any, kinds?: Record<string, { label: string }>) {
  if (c.anyOfKinds) return `Anything of these kinds: ${kindNames(c.kinds || [], kinds)}`;
  const parts: string[] = [];
  if (c.entities?.length) parts.push(`${c.entities.length} entit${c.entities.length > 1 ? 'ies' : 'y'}`);
  if (c.places?.length) parts.push(`${c.places.length} place${c.places.length > 1 ? 's' : ''}${c.inside ? ' (and everything in them)' : ''}`);
  if (c.watchlists?.length) parts.push(`${c.watchlists.length} watchlist${c.watchlists.length > 1 ? 's' : ''}`);
  if (c.allNotes) parts.push('everything in your notes'); else if (c.noteIds?.length) parts.push(`${c.noteIds.length} note${c.noteIds.length > 1 ? 's' : ''}`);
  if (c.positions) parts.push('your open positions');
  return parts.length ? `Watches ${parts.join(' · ')}` : 'Watches nothing yet';
}

function RuleEditor({ rule, onDone }: { rule: any; onDone: () => void }) {
  const { toast } = useApp();
  const [name, setName] = useState(rule.name || '');
  const [c, setC] = useState<any>({ ...rule.config });
  const set = (k: string, v: any) => setC((x: any) => ({ ...x, [k]: v }));
  const wls = useApi<any[]>('/watchlists');
  const notes = useApi<any[]>('/notes');
  const kinds = useApi<any>('/alerts?limit=1');
  const [saving, setSaving] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const anything = !!c.anyOfKinds;
  const toggleIn = (k: string, id: string) => set(k, (c[k] || []).includes(id) ? c[k].filter((x: string) => x !== id) : [...(c[k] || []), id]);
  const save = async () => {
    if (anything && !(c.kinds || []).length) { toast('Tick at least one kind of change.'); return; }
    setSaving(true);
    try {
      const config = { ...c, anyOfKinds: anything };
      if (rule.id) await api(`/alerts/rules/${rule.id}`, { method: 'PUT', body: { name, config } });
      else await api('/alerts/rules', { body: { name: name || 'Alert', config } });
      toast('Rule saved'); onDone();
    } catch (e: any) { toast(e.message); } finally { setSaving(false); }
  };
  const sendTest = async () => {
    setTest(null);
    try { const r = await api('/alerts/rules/test-webhook', { body: { ...c.webhook, name: name || 'Test' } }); setTest({ ok: r.ok, text: r.ok ? `Delivered: the destination answered ${r.answer}` : `Not delivered: the destination answered ${r.answer}` }); }
    catch (e: any) { setTest({ ok: false, text: e.message }); }
  };
  return (
    <Card title={rule.id ? `Edit “${rule.name}”` : 'New alert rule'} actions={<button className="btn sm ghost" onClick={onDone}>Cancel</button>}>
      <div className="stack" style={{ gap: 14 }}>
        <label className="field">Name<input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Taiwan & chips" /></label>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="lbl small muted">What to watch</legend>
          <label className="small" style={{ display: 'block' }}><input type="radio" name="watchMode" checked={!anything} onChange={() => set('anyOfKinds', false)} /> Specific things: entities, places, watchlists, your notes or positions</label>
          <label className="small" style={{ display: 'block' }}><input type="radio" name="watchMode" checked={anything} onChange={() => set('anyOfKinds', true)} /> Anything of the kinds ticked below, whatever it is about (shipping disruptions, data sources that stop…)</label>
        </fieldset>
        {!anything && <>
          <div><div className="lbl small muted">Entities</div>
            <div className="chips" style={{ marginBottom: 6 }}>{(c.entities || []).map((id: string) => <EntityChipById key={id} id={id} onRemove={() => toggleIn('entities', id)} />)}</div>
            <EntityPicker onPick={(e) => toggleIn('entities', e.id)} placeholder="Add a company, person, organisation, commodity…" exclude={c.entities || []} />
          </div>
          <div><div className="lbl small muted">Places (picked on the map or here)</div>
            <div className="chips" style={{ marginBottom: 6 }}>{(c.places || []).map((id: string) => <EntityChipById key={id} id={id} onRemove={() => toggleIn('places', id)} />)}</div>
            <EntityPicker onPick={(e) => toggleIn('places', e.id)} types={['country', 'state', 'city', 'region']} placeholder="Add a country, US state or city…" exclude={c.places || []} />
            <label className="small" style={{ display: 'block', marginTop: 4 }}><input type="checkbox" checked={c.inside !== false} onChange={(e) => set('inside', e.target.checked)} /> Include everything located there (companies headquartered, leaders, elections, conflicts…)</label>
          </div>
          <div className="grid2">
            <div><div className="lbl small muted">Watchlists</div>{!(wls.data || []).length ? <div className="tiny muted">No watchlists yet.</div> : (wls.data || []).map((w) => <label key={w.id} className="small" style={{ display: 'block' }}><input type="checkbox" checked={(c.watchlists || []).includes(w.id)} onChange={() => toggleIn('watchlists', w.id)} /> {w.name} ({w.entityIds.length})</label>)}</div>
            <div><div className="lbl small muted">Your research</div>
              <label className="small" style={{ display: 'block' }}><input type="checkbox" checked={!!c.allNotes} onChange={(e) => set('allNotes', e.target.checked)} /> Everything linked in any of my notes</label>
              <label className="small" style={{ display: 'block' }}><input type="checkbox" checked={!!c.positions} onChange={(e) => set('positions', e.target.checked)} /> My open positions</label>
              {!c.allNotes && <select className="input" multiple value={c.noteIds || []} onChange={(e) => set('noteIds', [...e.target.selectedOptions].map((o) => o.value))} style={{ height: 90, marginTop: 4 }} aria-label="Specific notes">
                {(notes.data || []).map((n: any) => <option key={n.id} value={n.id}>{n.title || 'Untitled note'}</option>)}
              </select>}
            </div>
          </div>
        </>}
        <div><div className="lbl small muted">{anything ? 'Kinds of change (tick at least one)' : 'Kinds of change (none ticked = all)'}</div>
          <div className="chips">{Object.entries<any>(kinds.data?.kinds || {}).map(([k, v]) => <label key={k} className="small chipCheck"><input type="checkbox" checked={(c.kinds || []).includes(k)} onChange={() => toggleIn('kinds', k)} /> {v.icon} {v.label}</label>)}</div>
        </div>
        <div className="grid2">
          <label className="field" title={IMPORTANCE_HELP}>Minimum importance: <strong>{c.minImportance ?? 5}/10</strong>
            <input type="range" min={1} max={10} value={c.minImportance ?? 5} onChange={(e) => set('minImportance', Number(e.target.value))} /></label>
          <div className="row wrap" style={{ gap: 8 }}>
            <label className="field" style={{ width: 110 }}>Price move %<input className="input" type="number" min={0} step={0.5} value={c.pricePct ?? 5} onChange={(e) => set('pricePct', e.target.value === '' ? null : Number(e.target.value))} /></label>
            <label className="field" style={{ width: 110 }}>Currency %<input className="input" type="number" min={0} step={0.5} value={c.fxPct ?? 2} onChange={(e) => set('fxPct', e.target.value === '' ? null : Number(e.target.value))} /></label>
            <label className="field" style={{ width: 110 }}>10y yield bp<input className="input" type="number" min={0} step={5} value={c.yieldBp ?? 15} onChange={(e) => set('yieldBp', e.target.value === '' ? null : Number(e.target.value))} /></label>
          </div>
        </div>
        <div><div className="lbl small muted">Delivery</div>
          <label className="small" style={{ display: 'block' }}><input type="checkbox" checked={c.browser !== false} onChange={(e) => set('browser', e.target.checked)} /> Desktop notification — only while the terminal is open in a browser tab</label>
          <div className="tiny muted" style={{ margin: '4px 0 6px' }}>To get alerts on your phone with the terminal closed, use ntfy: install the free ntfy app, subscribe to a topic name only you know, and paste https://ntfy.sh/&lt;your topic&gt; below with the format “ntfy”.</div>
          <div className="row wrap" style={{ gap: 8 }}>
            <input className="input" style={{ flex: '1 1 260px', minWidth: 0 }} aria-label="Phone or chat destination" placeholder="Optional: https://ntfy.sh/your-topic · hooks.slack.com/… · discord.com/api/webhooks/…" value={c.webhook?.url || ''} onChange={(e) => { setTest(null); set('webhook', e.target.value ? { url: e.target.value, format: c.webhook?.format || (/ntfy/.test(e.target.value) ? 'ntfy' : /discord/.test(e.target.value) ? 'discord' : 'slack') } : null); }} />
            <select className="input" style={{ width: 120 }} value={c.webhook?.format || 'slack'} onChange={(e) => set('webhook', { url: c.webhook?.url || '', format: e.target.value })} aria-label="Destination format">
              {['ntfy', 'slack', 'discord', 'json'].map((f) => <option key={f}>{f}</option>)}
            </select>
            {c.webhook?.url && <button className="btn sm" onClick={sendTest}>Send test</button>}
          </div>
          {test && <div className={`small${test.ok ? '' : ' bad'}`} role="status" style={{ marginTop: 4 }}>{test.ok ? '✓ ' : '⚠ '}{test.text}</div>}
          <div className="tiny muted" style={{ marginTop: 4 }}>Alerts leave within a minute, up to 10 in one message. A delivery counts only when the destination accepts it; a failed one is tried again after 1, 5, 15 and 60 minutes, then hourly, for 24 hours, and the list of rules shows the destination’s answer. At most 250 messages a day go to one destination (ntfy.sh’s daily limit); beyond that, one digest. Only Slack, Discord and ntfy.sh are allowed unless TERMINAL_WEBHOOK_HOSTS adds others.</div>
        </div>
        <div className="row" style={{ gap: 8 }}><button className="btn primary" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save rule'}</button><button className="btn" onClick={onDone}>Cancel</button></div>
      </div>
    </Card>
  );
}

function EntityChipById({ id, onRemove }: { id: string; onRemove: () => void }) {
  const { data } = useApi<any>(`/preview/${encodeURIComponent(id)}`, 3600_000);
  const e = data?.entity || { id, type: id.split(':')[0], name: id };
  return <EntityChip e={e} onRemove={onRemove} />;
}
