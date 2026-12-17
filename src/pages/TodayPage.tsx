// Today (function TODAY): one page per reader. What is due today and tomorrow, what changed on their
// watchlists, notes and open positions since they were last here, what changed in the world, the
// market moves past their thresholds (theirs first) and the sources that need attention; every line
// with its source, its time and a link, in the reader's own time zone. Below them, the daily brief: its
// time, zone and edition, whether a rule delivers it, when the next one comes, and the briefs already
// sent, each opened as it was sent. The page only reads what the server holds (GET /api/today); the
// server builds the brief from the same lines, so the two never disagree.
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, invalidate, useApi } from '../api';
import { useApp, useAuth } from '../state';
import { Card, EntityChip, Loading, SourceRef, Unavailable, useSources } from '../components/common';
import { isRealDay } from '../../shared/days';
import '../styles/today.css';

type SectionId = 'due' | 'lists' | 'world' | 'markets' | 'data';
interface EntityRef { id: string; type?: string; name: string; flag?: string }
interface Line {
  key: string; text: string; detail?: string; kind: string; kindLabel: string; importance?: number;
  at: string; recordedAt?: string; when: string; sourceId: string; source: string; url?: string; urlIs: 'item' | 'source' | 'none'; entities: EntityRef[];
}
interface Group { key: string; label: string; entity?: EntityRef; lines: Line[]; more: number }
interface Section { id: SectionId; title: string; groups: Group[]; total: number; shown: number; more: number; empty?: string; notes?: string[] }
interface SourceInfo { id: string; name: string; publisher?: string; license?: string; url?: string }
interface Edition { id: string; label: string; about: string }
/** A rule that hears the kind 'brief' for anything; `delivers` when its minimum importance lets a brief (importance 5) through. */
interface BriefRule { id: string; name: string; enabled: boolean; minImportance: number; delivers: boolean; browser?: boolean; dest?: string }
interface BriefState { on: boolean; rules: BriefRule[]; time: string; zone: string | null; edition: string; nextAt?: string; last?: { date: string; dueAt: string; queuedAt: string; late: boolean; lines: number } }
interface TodayData {
  generatedAt: string; signedIn: boolean; zone: string; zoneKnown: boolean; zoneFrom: 'browser' | 'chosen' | null; localDate: string; tomorrow: string;
  period: { from: string; to: string; basis: 'first-visit' | 'visit' | '24h' | '7d' }; edition: string; editions: Edition[]; editionNote: string; place?: EntityRef;
  sections: Section[]; notes: string[]; sources: SourceInfo[]; brief?: BriefState;
}
interface PastBrief { date: string; dueAt: string; queuedAt: string; late: boolean; lines: number }
interface BodyLine { text: string; source: string; sourceId: string; at: string; when: string; recordedAt?: string; url?: string; group?: string }
interface MessageBody { title: string; head: string[]; sections: { title: string; lines: BodyLine[]; more: number; empty?: string }[]; notes: string[]; sources: { id: string; name: string; publisher?: string; license?: string }[]; open?: string }
interface StoredBrief { date: string; dueAt: string; queuedAt: string; late: boolean; lateWhy: string | null; lines: number; zone: string; time: string; edition: string; period: { from: string; to: string }; skipped: string[]; body: MessageBody | null }
interface Delivery { ruleId: string; destination: string | null; format: string | null; pending: number; failing: number; givenUp: number; lastSentAt: string | null; lastError: string | null; lastErrorAt: string | null; waitUntil: string | null; digestAt: string | null }

// ───────── Times, in the reader's zone (the same words the server uses in a brief) ─────────
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const formats = new Map<string, Intl.DateTimeFormat>();
/** 'YYYY-MM-DD HH:MM' at an instant in a zone ('' for something that is not an instant). */
function wallIn(at: string, zone: string): string {
  const t = Date.parse(at);
  if (!Number.isFinite(t)) return '';
  let f = formats.get(zone);
  if (!f) {
    const o: Intl.DateTimeFormatOptions = { hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' };
    try { f = new Intl.DateTimeFormat('en-CA', { ...o, timeZone: zone }); } catch { f = new Intl.DateTimeFormat('en-CA', { ...o, timeZone: 'UTC' }); }
    formats.set(zone, f);
  }
  const p: Record<string, string> = {};
  for (const x of f.formatToParts(t)) p[x.type] = x.value;
  return `${p.year}-${p.month}-${p.day} ${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}
const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
/** 'Sat 27 Mar', or 'Sat 27 Mar 2027' with the year. */
const dayWords = (d: string, year = false) => `${WD[new Date(`${d}T12:00:00Z`).getUTCDay()]} ${Number(d.slice(8, 10))} ${MON[Number(d.slice(5, 7)) - 1]}${year ? ` ${d.slice(0, 4)}` : ''}`;
/** 'Sat 27 Mar 07:00' in the zone, with the year when it is not `today`'s. */
function atWords(at: string, zone: string, today?: string) {
  const w = wallIn(at, zone);
  return w ? `${dayWords(w.slice(0, 10), !!today && w.slice(0, 4) !== today.slice(0, 4))} ${w.slice(11)}` : '';
}
/** '2027-03-27 07:00 UTC' (the server's times are UTC instants), or the date of an all-day item. */
const utcWords = (at: string) => (isDay(at) ? `${at} (all day)` : Number.isFinite(Date.parse(at)) ? `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC` : at);
/** A line's time in full, for its tooltip and for an export: the item's own time and when it was recorded here. */
const fullWhen = (at: string, recordedAt?: string) => `${utcWords(at)}${recordedAt ? `; recorded here ${utcWords(recordedAt)}` : ''}`;
const absolute = (url: string) => (url.startsWith('/') ? `${window.location.origin}${url}` : url);
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** The browser's own zone (an IANA name), or '' when it does not say. */
const browserZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { return ''; } };
/** Every zone this browser knows, for the brief's zone picker. */
function zoneList(): string[] {
  let list: string[] = [];
  try { list = (Intl as any).supportedValuesOf?.('timeZone') ?? []; } catch { /* an older browser */ }
  return list.includes('UTC') ? list : [...list, 'UTC'];
}

/** Two columns from 1100 px wide; one below. */
function useWide() {
  const q = '(min-width: 1100px)';
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(q).matches);
  useEffect(() => {
    const m = window.matchMedia?.(q);
    if (!m) return;
    const on = () => setWide(m.matches);
    on(); m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}

/** The reader is looking: reported when the page opens, when its tab is shown again, and every 10
 *  minutes while it is shown. The answer is when "since your last visit" starts. */
function useVisit(on: boolean) {
  const [visit, setVisit] = useState<{ since: string; basis: 'first-visit' | 'visit' } | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!on) { setVisit(null); setReady(false); return; }
    let alive = true;
    const report = () => api<{ since: string; basis: 'first-visit' | 'visit' }>('/today/visit', { method: 'POST' })
      .then((v) => { if (alive) { setVisit((cur) => (cur && cur.since === v.since && cur.basis === v.basis ? cur : v)); setReady(true); } })
      .catch(() => { if (alive) setReady(true); });
    void report();
    const shown = () => { if (document.visibilityState === 'visible') void report(); };
    const every = window.setInterval(shown, 10 * 60_000);
    document.addEventListener('visibilitychange', shown);
    return () => { alive = false; window.clearInterval(every); document.removeEventListener('visibilitychange', shown); };
  }, [on]);
  return { visit, ready: !on || ready };
}

const PERIODS: { id: 'visit' | '24h' | '7d'; label: string }[] = [{ id: 'visit', label: 'Since your last visit' }, { id: '24h', label: 'Last 24 hours' }, { id: '7d', label: 'Last 7 days' }];
const ORDER_ONE: SectionId[] = ['due', 'lists', 'world', 'markets', 'data'];

export function TodayPage() {
  const { user } = useAuth();
  const [sp, setSp] = useSearchParams();
  const signedIn = !!user;
  const want = sp.get('period');
  const period = want === '24h' || want === '7d' || (want === 'visit' && signedIn) ? want : signedIn ? 'visit' : '24h';
  const edition = sp.get('edition') || '';
  const place = sp.get('place') || '';
  const all = sp.get('all') || '';
  const briefDate = sp.get('brief') || '';
  const zoneHere = useMemo(browserZone, []);
  const { visit, ready } = useVisit(signedIn);
  const set = (changes: Record<string, string | null>) => setSp((cur) => {
    const n = new URLSearchParams(cur);
    for (const [k, v] of Object.entries(changes)) { if (v) n.set(k, v); else n.delete(k); }
    return n;
  });

  const q = new URLSearchParams({ period });
  if (edition) q.set('edition', edition);
  if (place) q.set('place', place);
  if (all) q.set('all', all);
  if (!signedIn && zoneHere) q.set('zone', zoneHere);
  if (signedIn && period === 'visit' && visit) q.set('v', visit.since);
  // Signed in, "since your last visit" waits for the visit to be reported, so it starts at the right time.
  const path = user === undefined || briefDate || (period === 'visit' && !ready) ? null : `/today?${q}`;
  const { data, error } = useApi<TodayData>(path, 60_000);

  return (
    <div className="page wide tdyPage">
      <div className="tdyHead">
        <h1>Today</h1>
        {data && <span className="tdyDate">{dayWords(data.localDate, true)}</span>}
        {data && <span className="tdyZone" title="Each line’s time is in this zone; point at a time to see it in UTC.">Times in {data.zone}</span>}
      </div>
      <p className="small muted tdyIntro">
        What is due today and tomorrow, what changed on your watchlists, notes and open positions, what changed in the world, the market moves past their thresholds and the sources that need attention. Every line is what its source or this terminal recorded, in its own words, with its source, its time and a link: nothing here is summarised or written by the terminal.
      </p>
      {briefDate ? <StoredBriefView date={briefDate} signedIn={signedIn} authKnown={user !== undefined} onBack={() => set({ brief: null })} /> : (
        <>
          <div className="tdyControls" role="group" aria-label="What to show">
            <span className="tdyControl">
              <span className="lbl" id="tdy-period">Period</span>
              <span className="seg" role="group" aria-labelledby="tdy-period">
                {PERIODS.filter((p) => p.id !== 'visit' || signedIn).map((p) => (
                  <button key={p.id} type="button" className={period === p.id ? 'on' : ''} aria-pressed={period === p.id} onClick={() => set({ period: p.id === (signedIn ? 'visit' : '24h') ? null : p.id, all: null })}>{p.label}</button>
                ))}
              </span>
            </span>
            {data?.place ? (
              <span className="tdyPlace">
                <span className="lbl">Only lines about</span>
                <EntityChip e={{ id: data.place.id, type: (data.place.type || 'country') as any, name: data.place.name, flag: data.place.flag }} />
                <button type="button" className="btn ghost sm" onClick={() => set({ place: null, all: null })} aria-label={`Remove ${data.place.name}: show the edition again`} title={`Remove ${data.place.name}: show the edition again`}>× Remove</button>
              </span>
            ) : data && (
              <label className="tdyControl">
                <span className="lbl">Edition</span>
                <select className="input" value={edition || data.edition} onChange={(e) => set({ edition: e.target.value, all: null })} aria-describedby="tdy-edition-about">
                  {data.editions.map((x) => <option key={x.id} value={x.id} title={x.about}>{x.label}</option>)}
                </select>
              </label>
            )}
          </div>
          {data && <PeriodLine data={data} />}
          {data && !data.place && <EditionAbout data={data} />}
          {data && data.notes.length > 0 && (
            <div className="tdyNotes small" role="note" aria-label="About this period">
              <ul>{data.notes.map((n) => <li key={n}>{n}</li>)}</ul>
            </div>
          )}
          {!data && error ? <Unavailable>Today could not be loaded: {error.message}</Unavailable>
            : !data ? <Loading lines={8} />
            : <Sections data={data} all={all} signedIn={signedIn} onAll={(id) => set({ all: id || null })} />}
        </>
      )}
    </div>
  );
}

/** Which changes the page shows: since the last visit, or the last 24 hours or 7 days. */
function PeriodLine({ data }: { data: TodayData }) {
  const from = atWords(data.period.from, data.zone, data.localDate);
  const text = data.period.basis === 'first-visit' ? `Your first visit: changes from the 24 hours before it, since ${from}.`
    : data.period.basis === 'visit' ? `Changes since your last visit, which ended ${from}.`
    : data.period.basis === '7d' ? `Changes of the last 7 days, since ${from}.` : `Changes of the last 24 hours, since ${from}.`;
  return <p className="tdyPeriod" title={`From ${utcWords(data.period.from)} to ${utcWords(data.period.to)}`}>{text}</p>;
}

/** What the chosen edition holds, and what no regional edition holds. */
function EditionAbout({ data }: { data: TodayData }) {
  const ed = data.editions.find((e) => e.id === data.edition);
  return (
    <p className="tiny muted tdyEdition" id="tdy-edition-about">
      {ed && ed.id !== 'world' ? <><strong>{ed.label} edition:</strong> {ed.about} </> : null}{data.editionNote} Data warnings are shown in every edition.
    </p>
  );
}

function Sections({ data, all, signedIn, onAll }: { data: TodayData; all: string; signedIn: boolean; onAll: (id: string) => void }) {
  const wide = useWide();
  const sources = useMemo(() => Object.fromEntries(data.sources.map((s) => [s.id, s])), [data.sources]);
  const byId = Object.fromEntries(data.sections.map((s) => [s.id, s])) as Record<SectionId, Section | undefined>;
  const card = (id: SectionId) => { const s = byId[id]; return s ? <SectionCard key={id} s={s} data={data} sources={sources} all={all} signedIn={signedIn} onAll={onAll} /> : null; };
  const brief = <BriefCard key="brief" data={data} signedIn={signedIn} />;
  const foot = <SourcesFoot key="sources" list={data.sources} />;
  return wide ? (
    <>
      <div className="tdyGrid">
        <div className="tdyCol">{card('lists')}{card('world')}</div>
        <div className="tdyCol">{card('due')}{card('markets')}{card('data')}{brief}</div>
      </div>
      {foot}
    </>
  ) : <div className="tdyOne">{ORDER_ONE.map(card)}{brief}{foot}</div>;
}

/** One section: its lines in a table (the Export menu copies it with its source, time and link), its
 *  groups, what its caps left out, and why it is empty when it is. */
function SectionCard({ s, data, sources, all, signedIn, onAll }: { s: Section; data: TodayData; sources: Record<string, SourceInfo>; all: string; signedIn: boolean; onAll: (id: string) => void }) {
  const left = s.total - s.shown;
  const count = !s.total ? '' : left > 0 ? `${s.shown.toLocaleString('en-US')} of ${s.total.toLocaleString('en-US')}` : s.total.toLocaleString('en-US');
  return (
    <Card id={s.id} title={s.title} className="tdyCard" actions={count ? <span className="tiny muted" title={left > 0 ? `${s.shown} lines shown of ${s.total} found` : `${s.total} lines found`}>{count}</span> : undefined}>
      {s.groups.length > 0 && <LinesTable s={s} data={data} sources={sources} onAll={onAll} />}
      {!s.total && <EmptyText s={s} signedIn={signedIn} />}
      {s.notes?.map((n) => <p key={n} className="tiny muted tdySecNote">{n}</p>)}
      {(s.more > 0 || all === s.id) && (
        <div className="tdySecMore">
          {s.more > 0 && all !== s.id && <button type="button" className="btn sm" onClick={() => onAll(s.id)}>Show all {s.total.toLocaleString('en-US')} lines (+{s.more.toLocaleString('en-US')} more in {s.title})</button>}
          {s.more > 0 && all === s.id && <span className="tiny muted">+{s.more.toLocaleString('en-US')} more are not shown: “Show all” lists up to 500 lines.</span>}
          {all === s.id && <button type="button" className="btn ghost sm" onClick={() => onAll('')}>Show fewer</button>}
        </div>
      )}
    </Card>
  );
}

/** Why a section is empty, in the server's words, with where to go next. */
function EmptyText({ s, signedIn }: { s: Section; signedIn: boolean }) {
  const go = s.id === 'due' ? <Link to="/calendar">Open the calendar (CAL)</Link>
    : s.id === 'lists' ? (signedIn ? <Link to="/watchlists">Your watchlists (WL)</Link> : <Link to="/login">Sign in</Link>)
    : s.id === 'data' ? <Link to="/data">Data sources and health (DATA)</Link> : null;
  return <p className="small muted tdyEmpty">{s.empty || 'Nothing to show.'}{go ? <> {go}</> : null}</p>;
}

const COLS = 5;
function LinesTable({ s, data, sources, onAll }: { s: Section; data: TodayData; sources: Record<string, SourceInfo>; onAll: (id: string) => void }) {
  // The group is the kind in The world and Markets: the kind is said there, not on each line.
  const kindOnLine = s.id === 'due' || s.id === 'lists' || s.id === 'data';
  return (
    <table className="data tdyTable">
      <thead><tr><th>When</th><th>Line</th><th>Source</th><th>About</th><th className="r">Importance</th></tr></thead>
      {s.groups.map((g) => (
        <tbody key={g.key}>
          {g.label && <tr className="tdyGroup"><th colSpan={COLS} scope="rowgroup"><GroupLabel g={g} /></th></tr>}
          {g.lines.map((l) => <LineRow key={l.key} l={l} zone={data.zone} src={sources[l.sourceId]} kindOnLine={kindOnLine} />)}
          {g.more > 0 && <tr className="tdyMore"><td colSpan={COLS}><GroupMore g={g} s={s} onAll={onAll} /></td></tr>}
        </tbody>
      ))}
    </table>
  );
}

/** A group's label: its entity as a chip ("Russia"), after the kind when there is one ("Sanctions designations · Russia"). */
function GroupLabel({ g }: { g: Group }) {
  const e = g.entity;
  if (!e || !e.type) return <>{g.label}</>;
  const chip = <EntityChip e={{ id: e.id, type: e.type as any, name: e.name, flag: e.flag }} />;
  const suffix = ` · ${e.name}`;
  if (g.label === e.name) return <span className="tdyGroupLabel">{chip}</span>;
  return <span className="tdyGroupLabel">{g.label.endsWith(suffix) ? <>{g.label.slice(0, -suffix.length)} ·</> : g.label}{chip}</span>;
}

/** The places this page can show on their own (`place`, server/today.ts PLACE_TYPES). */
const TODAY_PLACES = new Set(['region', 'country', 'igo']);
/** "+3 more about Russia": for a region, country or organization, this page with only the lines about
 *  it and the section in full, for the same period, so the lines left out are there; for anything
 *  else its profile. A group with no entity shows the whole section. */
function GroupMore({ g, s, onAll }: { g: Group; s: Section; onAll: (id: string) => void }) {
  const [sp] = useSearchParams();
  const e = g.entity;
  const text = e ? `+${g.more.toLocaleString('en-US')} more about ${e.name}` : `+${g.more.toLocaleString('en-US')} more: ${g.label}`;
  if (e?.type) {
    if (TODAY_PLACES.has(e.type)) {
      const q = new URLSearchParams(sp); q.set('place', e.id); q.set('all', s.id);
      return <Link to={`/today?${q}`} title={`Every line about ${e.name} in “${s.title}”`}>{text}</Link>;
    }
    return <Link to={`/entity/${encodeURIComponent(e.id)}`} title={`${e.name}: its profile and its recent changes`}>{text}</Link>;
  }
  return <button type="button" className="linkish" onClick={() => onAll(s.id)}>{text}</button>;
}

/** A link that opens inside the terminal for its own pages, and in a new tab for a source's. */
function ItemLink({ url, children, className }: { url: string; children: React.ReactNode; className?: string }) {
  return url.startsWith('/') ? <Link to={url} className={className}>{children}</Link> : <a href={url} target="_blank" rel="noopener noreferrer" className={className}>{children}</a>;
}

function LineRow({ l, zone, src, kindOnLine }: { l: Line; zone: string; src?: SourceInfo; kindOnLine: boolean }) {
  const warn = l.key === 'calendar-not-built';
  const shownEntities = l.entities.slice(0, 3);
  const full = fullWhen(l.at, l.recordedAt);
  return (
    <tr className={warn ? 'tdyWarn' : undefined}>
      <td className="tdyWhen tab" data-label="When" title={full}>{l.when || '—'}<div hidden>{full}</div></td>
      <td className="tdyText" data-label="Line">
        {warn && <span className="tdyWarnMark" aria-hidden="true">!</span>}
        {l.url && l.urlIs === 'item' ? <ItemLink url={l.url}>{l.text}</ItemLink> : l.text}
        {l.url && l.urlIs === 'source' && <> <ItemLink url={l.url} className="tdySrcPage">source page ↗</ItemLink></>}
        {(kindOnLine || l.detail) && <div className="tdyDetail">{kindOnLine && <span className="tdyKind">{l.kindLabel}</span>}{kindOnLine && l.detail ? ' · ' : ''}{l.detail}</div>}
        {/* The link's address, for the Export menu: a copied or saved table keeps where each line leads. */}
        {l.url && <div hidden>{absolute(l.url)}</div>}
      </td>
      <td className="tdySrc" data-label="Source">
        <SourceName name={l.source} src={src} />
      </td>
      <td className="tdyAbout" data-label="About">{shownEntities.length > 0 ? (
        <span className="tdyChips">
          {shownEntities.map((e) => (e.type ? <EntityChip key={e.id} e={{ id: e.id, type: e.type as any, name: e.name, flag: e.flag }} /> : <span key={e.id} className="tdyPlain">{e.name}</span>))}
          {l.entities.length > shownEntities.length && <span className="tdyPlain" title={l.entities.slice(3).map((e) => e.name).join(', ')}>+{l.entities.length - shownEntities.length}</span>}
        </span>
      ) : null}</td>
      <td className="tdyImp r" data-label="Importance">{l.importance != null ? <span className={`imp imp${Math.min(10, Math.max(1, l.importance))}`} title="Importance, 1–10, as its source’s rule grades it">{l.importance}/10</span> : null}</td>
    </tr>
  );
}

/** A source by the short name a line shows, linked to its home page; its full name, publisher and terms on hover. */
/** A source's name as a link to its page. A long name that runs on after " — " ("Federal Register documents
 *  API — proclamations, executive orders, …") shows its head; the rest stays in the cell, hidden, so the
 *  tooltip and Export keep the whole name. */
function SourceName({ name, src }: { name: string; src?: SourceInfo | { id: string; name: string; publisher?: string; license?: string; url?: string } }) {
  const title = src ? `${src.publisher ? `${src.publisher} — ` : ''}${src.name}${src.license ? ` · ${src.license}` : ''}` : name;
  const cut = name.length > 40 ? name.indexOf(' — ') : -1;
  const shown = cut > 0 ? <>{name.slice(0, cut)}<span hidden>{name.slice(cut)}</span></> : name;
  return src?.url ? <a href={src.url} target="_blank" rel="noopener noreferrer" title={title}>{shown}</a> : <span title={title}>{shown}</span>;
}

/** Every source the lines shown come from, with its publisher and terms, as each asks to be credited. */
function SourcesFoot({ list }: { list: SourceInfo[] }) {
  if (!list.length) return null;
  return (
    <details className="tiny muted" style={{ marginTop: 4 }}>
      <summary>Sources of the lines shown ({list.length})</summary>
      <ul className="tdySources">{list.map((s) => <li key={s.id}><SourceRef id={s.id} prefix="" /></li>)}</ul>
    </details>
  );
}

// ───────── Your daily brief ─────────
function BriefCard({ data, signedIn }: { data: TodayData; signedIn: boolean }) {
  if (!signedIn || !data.brief) {
    return (
      <Card id="brief" title="Your daily brief" className="tdyCard">
        <p className="small tdyEmpty">Sign in to see what changed on your watchlists, notes and positions, and to get a daily brief: these lines at a time you choose, in your inbox, as a desktop notification and on your phone or in a chat channel. <Link to="/login">Sign in or create an account</Link></p>
      </Card>
    );
  }
  return <BriefPanel data={data} b={data.brief} />;
}

function BriefPanel({ data, b }: { data: TodayData; b: BriefState }) {
  const { toast } = useApp();
  const past = useApi<PastBrief[]>('/today/briefs', 60_000);
  const deliveries = useApi<{ rules: Delivery[] }>('/alerts/deliveries', 60_000);
  const here = useMemo(browserZone, []);
  const zones = useMemo(zoneList, []);
  const [time, setTime] = useState(b.time);
  const [zone, setZone] = useState(b.zone ?? '');
  const [edition, setEdition] = useState(b.edition);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setTime(b.time); setZone(b.zone ?? ''); setEdition(b.edition); }, [b.time, b.zone, b.edition]);
  const changed = time !== b.time || zone !== (b.zone ?? '') || edition !== b.edition;
  const zoneShown = b.zone || 'UTC';

  const save = async () => {
    const body: Record<string, string> = {};
    if (time !== b.time) body.time = time;
    if (zone && zone !== b.zone) body.zone = zone; // only a zone picked here is "chosen": the browser's reports no longer replace it
    if (edition !== b.edition) body.edition = edition;
    setBusy(true);
    try {
      const r = await api<{ nextAt?: string; zone: string | null }>('/today/settings', { method: 'PUT', body });
      toast(r.nextAt ? `Saved. Next brief: ${atWords(r.nextAt, r.zone || 'UTC')}` : 'Saved');
      invalidate('/today');
    } catch (e: any) { toast(e.message); } finally { setBusy(false); }
  };
  const turnOn = async () => {
    setBusy(true);
    try { await api('/today/rule', { method: 'POST' }); toast('The daily brief is on again: the rule “Daily brief” delivers it'); invalidate('/today'); invalidate('/alerts'); }
    catch (e: any) { toast(e.message); } finally { setBusy(false); }
  };

  const on = b.rules.filter((r) => r.enabled && r.delivers);
  const paused = b.rules.filter((r) => !r.enabled && r.delivers);
  // Rules that hear briefs from an importance above the brief's 5: they get none, whatever their state.
  const low = b.rules.filter((r) => !r.delivers);
  const names = (rs: BriefRule[]) => rs.map((r) => `“${r.name}”`).join(' and ');
  const lowNames = low.map((r) => `“${r.name}” (importance ${r.minImportance} and up${r.enabled ? '' : ', paused'})`).join(' and ');
  const lowSentence = !low.length ? null : low.length > 1 ? <> The rules {lowNames} get no brief: a daily brief is importance 5.</>
    : <> The rule {lowNames} gets no brief: a daily brief is importance 5.</>;
  /** Where the rules deliver it: "puts it in your inbox, shows a desktop notification … and sends it to ntfy.sh"
   *  (one rule), "put …, show … and send …" (several). */
  const ways = (rs: BriefRule[]) => {
    const v = (verb: string) => (rs.length > 1 ? verb : `${verb}s`);
    const w = [`${v('put')} it in your inbox`];
    if (rs.some((r) => r.browser !== false)) w.push(`${v('show')} a desktop notification while the terminal is open in a tab`);
    const dests = [...new Set(rs.map((r) => r.dest).filter(Boolean))] as string[];
    if (dests.length) w.push(`${v('send')} it to ${dests.join(' and ')}`);
    return w.length > 1 ? `${w.slice(0, -1).join(', ')} and ${w.at(-1)}` : w[0];
  };
  const due = b.nextAt && Date.parse(b.nextAt) <= Date.now();
  const dests = (deliveries.data?.rules || []).filter((d) => d.destination && b.rules.some((r) => r.id === d.ruleId));

  return (
    <Card id="brief" title="Your daily brief" className="tdyCard">
      <p className="small tdyBriefState">
        {b.on ? <><span className="tdyOn">On.</span> Every day at {b.time}, {b.zone ? b.zone : 'UTC (your time zone is not known yet)'}, the rule{on.length > 1 ? 's' : ''} {names(on)} {ways(on)}. <Link to="/alerts?tab=rules">Change {on.length > 1 ? 'them' : 'it'}, or add a phone or chat destination, on the Alerts page</Link>.{lowSentence}</>
          : paused.length ? <><span className="tdyOff">Off.</span> The rule{paused.length > 1 ? 's' : ''} {names(paused)} {paused.length > 1 ? 'are' : 'is'} paused, so no brief is sent.{low.length
            ? <>{lowSentence} <Link to="/alerts?tab=rules">Change them on the Alerts page</Link>.</>
            : <> <Link to="/alerts?tab=rules">Resume {paused.length > 1 ? 'them' : 'it'} on the Alerts page</Link>.</>}</>
          : low.length ? <><span className="tdyOff">Off.</span> No rule delivers the brief.{lowSentence} {low.length > 1
            ? <Link to="/alerts?tab=rules">Lower their minimum importance to 5 or less on the Alerts page</Link>
            : <Link to="/alerts?tab=rules">Lower its minimum importance to 5 or less on the Alerts page</Link>}.</>
          : <><span className="tdyOff">Off.</span> No rule delivers the brief: the rule “Daily brief” was deleted. <button type="button" className="btn sm primary" disabled={busy} onClick={() => void turnOn()}>Turn the daily brief back on</button></>}
      </p>
      {b.on && b.nextAt && (
        <p className="tdyNext" title={utcWords(b.nextAt)}>
          {due ? <>Due now: <strong>{atWords(b.nextAt, zoneShown, data.localDate)}</strong>. It goes within a few minutes.</> : <>Next brief: <strong>{atWords(b.nextAt, zoneShown, data.localDate)}</strong></>}
        </p>
      )}
      {dests.map((d) => (
        <p key={d.ruleId} className="tdyDest muted">
          {d.destination}{d.format ? ` (${d.format})` : ''}: {d.lastSentAt ? `last delivered ${atWords(d.lastSentAt, zoneShown, data.localDate)}` : 'nothing delivered yet'}
          {d.pending > 0 ? ` · ${plural(d.pending, 'message')} waiting${d.waitUntil ? ` until ${atWords(d.waitUntil, zoneShown, data.localDate)}` : ''}` : ''}
          {d.givenUp > 0 ? ` · ${plural(d.givenUp, 'message')} given up in the past 7 days` : ''}
          {d.lastError ? <span className="tdyFail"> · last error{d.lastErrorAt ? ` ${atWords(d.lastErrorAt, zoneShown, data.localDate)}` : ''}: {d.lastError}</span> : null}
        </p>
      ))}
      <form onSubmit={(e) => { e.preventDefault(); if (changed && !busy) void save(); }} aria-label="When and how the brief comes">
        <div className="tdyForm">
          <label className="field">Time
            <input className="input" type="time" value={time} required onChange={(e) => setTime(e.target.value)} />
          </label>
          <label className="field">Time zone
            <select className="input" value={zone} onChange={(e) => setZone(e.target.value)}>
              {!b.zone && <option value="">Not known yet (UTC is used)</option>}
              {here && <option value={here}>{here} (this browser)</option>}
              {zones.filter((z) => z !== here).map((z) => <option key={z} value={z}>{z}</option>)}
              {b.zone && !zones.includes(b.zone) && b.zone !== here && <option value={b.zone}>{b.zone}</option>}
            </select>
          </label>
          <label className="field">Edition
            <select className="input" value={edition} onChange={(e) => setEdition(e.target.value)}>
              {data.editions.map((x) => <option key={x.id} value={x.id} title={x.about}>{x.label}</option>)}
            </select>
          </label>
        </div>
        <div className="tdyFormFoot">
          <button type="submit" className="btn sm primary" disabled={!changed || busy}>Save</button>
          <span className="tiny muted">{data.zoneFrom === 'chosen' ? 'You chose this zone; your browser’s zone does not replace it.' : b.zone ? 'The zone is your browser’s, taken when you signed in. Choosing one here keeps it.' : 'Your zone is taken from your browser when you sign in, or choose one here.'}</span>
        </div>
      </form>
      <div className="tdyBriefs">
        <h3>Briefs sent</h3>
        {past.error && !past.data ? <Unavailable>The list of briefs could not be loaded: {past.error.message}</Unavailable>
          : !past.data ? <Loading lines={2} />
          : !past.data.length ? <p className="small muted tdyEmpty">No brief sent yet.{b.on && b.nextAt ? ` The first comes ${atWords(b.nextAt, zoneShown, data.localDate)}.` : ''}</p>
          : (
            <table className="data tdyTable">
              <thead><tr><th>Date</th><th>Brief</th><th>Sent</th></tr></thead>
              <tbody>{past.data.map((p) => (
                <tr key={p.date}>
                  <td className="tdyWhen tab" data-label="Date">{dayWords(p.date)}</td>
                  <td className="tdyText" data-label="Brief">
                    <Link to={`/today?brief=${p.date}`}>Daily brief, {dayWords(p.date, true)}: {p.lines ? plural(p.lines, 'line') : 'nothing new'}</Link>
                    <div hidden>{absolute(`/today?brief=${p.date}`)}</div>
                  </td>
                  <td className="tdySrc" data-label="Sent" title={fullWhen(p.queuedAt)}>{atWords(p.queuedAt, zoneShown, data.localDate)}{p.late ? <>, <strong>late</strong> (due {atWords(p.dueAt, zoneShown, data.localDate)})</> : null}<div hidden>{fullWhen(p.queuedAt)}</div></td>
                </tr>
              ))}</tbody>
            </table>
          )}
      </div>
    </Card>
  );
}

// ───────── A brief as it was sent ─────────
function StoredBriefView({ date, signedIn, authKnown, onBack }: { date: string; signedIn: boolean; authKnown: boolean; onBack: () => void }) {
  // A date that does not exist (2026-13-45, 2026-02-30) is said to be one, signed in or out; every
  // later line names only a real day.
  const valid = isRealDay(date);
  const { data, error } = useApi<StoredBrief>(signedIn && valid ? `/today/briefs/${date}` : null, 300_000);
  const sources = useSources();
  const back = <p className="small"><button type="button" className="linkish" onClick={onBack}>← Back to today</button></p>;
  if (!valid) return <>{back}<Unavailable>“{date}” is not a date: a brief’s address ends with its date, as in ?brief=2027-03-27.</Unavailable></>;
  if (!authKnown) return <Loading lines={6} />;
  if (!signedIn) return <>{back}<Card title="Daily brief"><p className="small tdyEmpty">Briefs are private to the account they were sent to. <Link to="/login">Sign in</Link> to read this one.</p></Card></>;
  if (error && !data) return <>{back}<Unavailable>{error.status === 404 ? `You have no brief for ${dayWords(date, true)}.` : `The brief could not be loaded: ${error.message}`}</Unavailable></>;
  if (!data) return <Loading lines={8} />;
  const body = data.body;
  const zone = data.zone;
  return (
    <>
      {back}
      <Card id="brief" title={body?.title ?? `Daily brief, ${dayWords(data.date, true)}`} className="tdyCard">
        {body ? <ul className="small tdyStoredHead">{body.head.map((h) => <li key={h} className={h.startsWith('Sent late') ? 'tdyLate' : undefined}>{h}</li>)}</ul>
          : <p className="small muted">The message of this brief is no longer kept: a brief’s message is kept with its change, for 120 days.</p>}
        <p className="tiny muted" style={{ margin: '6px 0 0' }}>
          Due {atWords(data.dueAt, zone)}, sent {atWords(data.queuedAt, zone)}{data.late ? ' (late)' : ''} · times in {zone} · period {utcWords(data.period.from)} to {utcWords(data.period.to)} · {data.edition === 'world' ? 'World' : data.edition} edition
        </p>
      </Card>
      {body?.sections.map((s, i) => (
        <Card key={`${i}-${s.title}`} id={`brief-${i + 1}`} title={s.title} className="tdyCard" actions={s.lines.length ? <span className="tiny muted">{s.lines.length}{s.more ? ` of ${s.lines.length + s.more}` : ''}</span> : undefined}>
          {s.lines.length > 0 ? <BodyTable lines={s.lines} sources={sources} /> : <p className="small muted tdyEmpty">{s.empty || 'Nothing in this section.'}</p>}
          {s.more > 0 && <p className="tiny muted tdySecNote">+{s.more.toLocaleString('en-US')} more in {s.title} were left out of the brief (its caps). Today’s page lists them with “Show all”.</p>}
        </Card>
      ))}
      {body && (body.notes.length > 0 || body.sources.length > 0) && (
        <Card id="brief-notes" title="Notes and sources" className="tdyCard">
          {body.notes.length > 0 && <ul className="small tdyStoredHead">{body.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
          {body.sources.length > 0 && <ul className="tiny muted tdySources" style={{ marginTop: 8 }}>{body.sources.map((s) => <li key={s.id}><SourceRef id={s.id} prefix="" /></li>)}</ul>}
        </Card>
      )}
    </>
  );
}

/** A section of a stored brief: When, Line, Source, grouped as it was sent. */
function BodyTable({ lines, sources }: { lines: BodyLine[]; sources: Record<string, { id: string; name: string; publisher?: string; license?: string; url?: string }> }) {
  const groups: { label: string; lines: BodyLine[] }[] = [];
  for (const l of lines) { const g = groups.at(-1); if (g && g.label === (l.group || '')) g.lines.push(l); else groups.push({ label: l.group || '', lines: [l] }); }
  return (
    <table className="data tdyTable">
      <thead><tr><th>When</th><th>Line</th><th>Source</th></tr></thead>
      {groups.map((g, i) => (
        <tbody key={`${i}-${g.label}`}>
          {g.label && <tr className="tdyGroup"><th colSpan={3} scope="rowgroup">{g.label}</th></tr>}
          {g.lines.map((l, j) => {
            const full = fullWhen(l.at, l.recordedAt);
            return (
              <tr key={`${j}-${l.text}`} className={l.sourceId === 'terminal-audit' && l.text.startsWith('The calendar has not been built') ? 'tdyWarn' : undefined}>
                <td className="tdyWhen tab" data-label="When" title={full}>{l.when || '—'}<div hidden>{full}</div></td>
                <td className="tdyText" data-label="Line">{l.url ? <ItemLink url={l.url}>{l.text}</ItemLink> : l.text}{l.url && <div hidden>{absolute(l.url)}</div>}</td>
                <td className="tdySrc" data-label="Source"><SourceName name={l.source} src={sources[l.sourceId]} /></td>
              </tr>
            );
          })}
        </tbody>
      ))}
    </table>
  );
}
