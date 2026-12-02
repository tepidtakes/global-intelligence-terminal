import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, useApi } from '../api';
import { useApp, useAuth, useIsDark } from '../state';
import { WorldMap, type HoverInfo, type CityPoint, type PointFeature, type PointHit } from '../map/WorldMap';
import { overlayDef, overlayColor, radiusFor, overlayByWords, overlayVariants, type OverlayData, type OverlayPoint } from '../map/overlays';
import { colorize, palette, layerDefFor, defaultFill, tooltipValue, LAYERS, type LayerData, type LayerDef } from '../map/layers';
import { LayerPanel } from '../map/LayerPanel';
import { PreviewPane } from './PreviewPane';
import { fmtUnit, TYPE_ICON } from '../format';
import { SourceRef } from '../components/common';
import { fmtWhen } from '../map/pointText';

let lastHandledFly = 0;

/** The map layer that words name best: its label first, then its keywords and hint ("inflation", "gdp per person", "sanctions"). */
function layerByWords(words: string): LayerDef | undefined {
  const toks = words.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (!toks.length) return undefined;
  const has = (text: string | undefined, t: string) => !!text && new RegExp(`\\b${t}`).test(text.toLowerCase());
  let best: { def: LayerDef; score: number } | undefined;
  for (const def of LAYERS) {
    const label = def.label.toLowerCase();
    let score = label === toks.join(' ') ? 100 : 0;
    for (const t of toks) {
      const s = has(def.label, t) ? 10 : def.id.toLowerCase().split(/[^a-z0-9]+/).includes(t) ? 8 : has(def.keywords, t) ? 5 : has(def.variants?.map((v) => v.label).join(' '), t) ? 3 : has(def.hint, t) ? 1 : 0;
      if (!s) { score = 0; break; }
      score += s;
    }
    // Among equals the shorter label is the closer match ("Inflation" before "Inflation forecast").
    if (score && (!best || score > best.score || (score === best.score && label.length < best.def.label.length))) best = { def, score };
  }
  return best?.def;
}

export function MapPage() {
  const { map: cfg, setMap, selected, select, flyRequest, viewRef, toast } = useApp();
  const { user } = useAuth();
  const dark = useIsDark();
  const pal = useMemo(() => palette(dark), [dark]);
  const [hover, setHover] = useState<HoverInfo | null>(null);
  const [showSidebar, setShowSidebar] = useState(false);
  const [fly, setFly] = useState<{ id: string; n: number; coords?: [number, number] } | null>(null);
  const onPoints = Array.isArray(cfg.points) ? cfg.points.filter((id) => overlayDef(id)) : [];
  const [pointHover, setPointHover] = useState<PointHit | null>(null);
  const [pinned, setPinned] = useState<{ oid: string; pid: string } | null>(null);
  // Links can open the map on a layer: /?fill=sanctions:ALL (the parameter is removed once applied).
  const [sp, setSp] = useSearchParams();
  // Also on an entity (/?show=country:DEU selects it and flies there) and on a layer named in words
  // (/?layer=inflation picks the layer whose label fits best): how the command line opens the map.
  useEffect(() => {
    const f = sp.get('fill'), show = sp.get('show'), words = sp.get('layer'), pts = sp.get('points');
    if (!f && !show && !words && !pts) return;
    if (f && layerDefFor(f)) setMap({ fill: f });
    // /?points=quakes,… turns point overlays on, keeping the layer underneath.
    const addPoints = (ids: string[]) => { const sib = (a: string, b: string) => overlayVariants(a).some((o) => o.id === b); const known = ids.filter((id) => overlayDef(id)).filter((id, i, a) => !a.slice(i + 1).some((k) => sib(k, id))); if (known.length) setMap({ points: [...new Set([...onPoints.filter((x) => !known.some((k) => sib(k, x))), ...known])] }); };
    if (pts) addPoints(pts.split(','));
    if (words) {
      const def = layerByWords(words); const ov = def ? undefined : overlayByWords(words);
      if (def) setMap({ fill: defaultFill(def) }); else if (ov) addPoints([ov.id]); else toast(`No map layer is called “${words}”`);
    }
    // Flying to an organization colours the map by its members: not when a layer was asked for in the same breath.
    if (show) select(show, { fly: !(words && show.startsWith('igo:')) });
    sp.delete('fill'); sp.delete('show'); sp.delete('layer'); sp.delete('points'); setSp(sp, { replace: true });
  }, [sp]);

  const nav = useApi<any[]>('/geo/nav', 3600_000);
  const citiesQ = useApi<any[]>('/entities?type=city', 3600_000);
  const ccn3ToIso3 = useMemo(() => {
    const m: Record<string, string> = {};
    for (const r of nav.data || []) for (const c of r.countries) if (c.ccn3) m[c.ccn3] = c.iso3;
    return m;
  }, [nav.data]);
  const cities: CityPoint[] = useMemo(() => (citiesQ.data || []).filter((c) => c.coords).map((c) => ({ id: c.id, name: c.name, coords: c.coords, tier: c.attrs?.tier || 3, capital: !!c.attrs?.capital })), [citiesQ.data]);

  // Active fill layer data
  const layerPath = useMemo(() => {
    const f = cfg.fill;
    if (f === 'none') return null;
    if (f === 'exposure' && !user) return null;
    if (f === 'igo') return `/map/layer/igo?igos=${encodeURIComponent(cfg.igos.join(','))}${cfg.igoYear ? `&year=${cfg.igoYear}` : ''}`;
    if (f === 'commodity') return '/map/layer/commodity:crude-oil';
    if (f === 'trade') return '/map/layer/trade:X:2709';
    if (f === 'fx') return '/map/layer/fx:y1';
    return `/map/layer/${encodeURIComponent(f)}${f.startsWith('wb:') && cfg.year ? `?year=${cfg.year}` : ''}`;
  }, [cfg.fill, cfg.igos, cfg.igoYear, cfg.year, user]);
  const layer = useApi<LayerData>(layerPath, 600_000);
  const fillDef = layerDefFor(cfg.fill);
  const { colors, legend } = useMemo(() => colorize(layer.data, pal, cfg.classify, fillDef, cfg.fill), [layer.data, pal, cfg.classify, fillDef, cfg.fill]);

  // Point overlays: one request for all that are on; each one's failure is reported on its own.
  const ov = useApi<{ overlays: Record<string, OverlayData>; errors: Record<string, string> }>(onPoints.length ? `/map/overlays?ids=${onPoints.join(',')}` : null, 300_000);
  const pointFeatures: PointFeature[] = useMemo(() => {
    const out: PointFeature[] = [];
    for (const oid of onPoints) {
      const d = ov.data?.overlays[oid]; const def = overlayDef(oid); if (!d) continue;
      const sizes = d.points.map((p) => p.size).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const min = Math.min(...sizes), max = Math.max(...sizes);
      const catIndex = new Map(d.categories.map((c, i) => [c.key, i]));
      for (const p of d.points) out.push({ oid, pid: p.id, lon: p.lon, lat: p.lat, color: overlayColor(def, p.level, dark, catIndex.get(p.level) ?? 0), r: radiusFor(p.size, min, max, d.sizeScale) });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ov.data, onPoints.join(','), dark]);
  const findPoint = (h: { oid: string; pid: string } | null): OverlayPoint | undefined => (h ? ov.data?.overlays[h.oid]?.points.find((p) => p.id === h.pid) : undefined);
  const pinnedPoint = findPoint(pinned);
  useEffect(() => { if (pinned && !onPoints.includes(pinned.oid)) setPinned(null); }, [onPoints.join(','), pinned]);

  const overlay = useApi<any[]>(cfg.overlayIgo ? `/igo/${encodeURIComponent(cfg.overlayIgo)}/members` : null, 600_000);
  const overlayIso = useMemo(() => (overlay.data || []).filter((m) => m.active).map((m) => m.iso3), [overlay.data]);

  // Preview of the selected entity (also gives a geographic anchor for non-geo entities)
  const preview = useApi<any>(selected ? `/preview/${encodeURIComponent(selected)}` : null, 30_000);
  const highlightId = preview.data?.anchor?.id || (selected && /^(country|state|county|city):/.test(selected) ? selected : null);

  // Resolve fly requests (from search, profiles, navigator) to a geographic anchor.
  useEffect(() => {
    // Each request flies once; returning to the map keeps the last position instead of replaying it.
    if (!flyRequest || flyRequest.n === lastHandledFly) return;
    lastHandledFly = flyRequest.n;
    const id = flyRequest.id;
    if (id.startsWith('igo:')) { setMap({ fill: 'igo', igos: [id], igoYear: null }); setFly({ id: 'world', n: flyRequest.n, coords: [15, 30] }); return; }
    api(`/preview/${encodeURIComponent(id)}`).then((pv) => { if (pv.anchor) setFly({ id: pv.anchor.id, coords: pv.anchor.coords, n: flyRequest.n }); }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flyRequest?.n]);

  const onSelect = (id: string) => {
    const flyToIt = id.startsWith('country:') || id.startsWith('state:');
    select(id);
    if (flyToIt) setFly((f) => ({ id, n: (f?.n || 0) + 1 }));
  };

  const tooltip = hover && (() => {
    const v = hover.iso3 && hover.kind === 'country' ? layer.data?.values[hover.iso3] : undefined;
    let line: string | null = null;
    if (layer.data && hover.kind === 'country') {
      if (layer.data.kind === 'numeric') line = v ? `${tooltipValue(fillDef, v, layer.data.unit)} (${v.period})` : 'No data';
      else line = v ? (layer.data.categories?.find((c) => c.key === v)?.label || v) : (layer.data.kind === 'categorical' && cfg.fill === 'igo' ? 'Not a member' : 'No data');
    }
    const detail = hover.iso3 ? layer.data?.detail?.[hover.iso3] : undefined;
    return (
      <div className="tooltip" style={{ left: Math.min(hover.x + 14, 99999), top: hover.y + 14 }}>
        <div className="t">{hover.name}</div>
        {line && <div className="small">{line}</div>}
        {detail && <div className="tiny muted">{detail}</div>}
        <div className="tiny muted">{hover.kind === 'country' ? 'Click to select · zooms in' : hover.kind === 'state' ? 'State — click to select' : 'County — click to select'}</div>
      </div>
    );
  })();

  const hoverPoint = findPoint(pointHover);
  const pointTip = pointHover && hoverPoint && (
    <div className="tooltip" style={{ left: pointHover.x + 14, top: pointHover.y + 14 }}>
      <div className="t">{hoverPoint.label}</div>
      {hoverPoint.when && <div className="small">{fmtWhen(hoverPoint.when)}</div>}
      {hoverPoint.detail && <div className="tiny muted">{hoverPoint.detail}</div>}
      <div className="tiny muted">Click for details</div>
    </div>
  );

  const crumbs = preview.data ? [...(preview.data.parents || []), preview.data.entity] : [];
  const def = layerDefFor(cfg.fill);

  return (
    <div className={`mapPage ${selected ? 'hasPreview' : 'noPreview'} ${showSidebar ? 'showSidebar' : ''}`}>
      <LayerPanel nav={nav.data || []} onNavigate={(id) => { select(id, { fly: true }); setShowSidebar(false); }} />
      <div className="mapWrap">
        {nav.data ? (
          <WorldMap ccn3ToIso3={ccn3ToIso3} colors={colors} overlayIso={overlayIso} pal={pal} highlightId={highlightId}
            showAdmin={cfg.showAdmin} showCities={cfg.showCities} cities={cities} viewRef={viewRef} fly={fly}
            onHover={setHover} onSelect={onSelect}
            points={pointFeatures} onPointHover={setPointHover} onPointClick={(h) => setPinned({ oid: h.oid, pid: h.pid })} />
        ) : <div className="empty" style={{ paddingTop: 80 }}>{nav.error ? `Could not load geography: ${nav.error.message}` : 'Loading map…'}</div>}
        <div className="breadcrumbs">
          <button className="chip" onClick={() => setShowSidebar((s) => !s)} style={{ cursor: 'pointer' }} aria-label="Toggle layers panel">☰ Layers</button>
          <button className="chip" style={{ cursor: 'pointer' }} onClick={() => { select(null); setFly((f) => ({ id: 'world', n: (f?.n || 0) + 1, coords: [10, 25] })); }}>🌐 World</button>
          {crumbs.filter((c: any) => c && c.type !== 'region').map((c: any) => (
            <button key={c.id} className="chip" style={{ cursor: 'pointer', fontWeight: c.id === selected ? 650 : 400 }} onClick={() => select(c.id, { fly: true })}>
              <span className="ico">{c.flag || TYPE_ICON[c.type]}</span>{c.name}
            </button>
          ))}
        </div>
        {pointTip || tooltip}
        {pinned && pinnedPoint && (
          <PointCard p={pinnedPoint} overlayLabel={ov.data?.overlays[pinned.oid]?.label || overlayDef(pinned.oid)?.label || ''} page={overlayDef(pinned.oid)?.page}
            onClose={() => setPinned(null)} onOpen={(id) => select(id, { fly: true })} />
        )}
        {(legend || layer.loading || layer.error || (cfg.fill === 'exposure' && !user) || onPoints.length > 0) && (
          <div className="legend" aria-live="polite">
            {cfg.fill === 'none' ? null : cfg.fill === 'exposure' && !user ? <div>Sign in to map your positions’ exposure.</div> :
              layer.error && !layer.data ? <div className="err">Layer unavailable: {layer.error.message}</div> :
              !legend ? <div className="muted">Loading {def?.label || 'layer'}…</div> : (
              <>
                <div className="ttl">{legend.title}{layer.loading && <span className="muted"> · updating…</span>}</div>
                {legend.hint && <div className="lhint">{legend.hint}</div>}
                {legend.rows.map((r) => <div className="lr" key={r.label}><span className="sw" style={{ background: r.color }} />{r.label}</div>)}
                {legend.period && <div className="tiny muted" style={{ marginTop: 4 }}>Period: {legend.period}</div>}
                {legend.note && <div className="tiny muted" style={{ marginTop: 4 }}>{legend.note}</div>}
                {legend.stale && <div className="tiny" style={{ color: 'var(--warn)' }}>Provider unreachable — showing last cached copy.</div>}
                <div style={{ marginTop: 4 }}>{[...new Set(legend.sourceIds || [])].slice(0, 2).map((s) => <div key={s}><SourceRef id={s} /></div>)}</div>
                {new Set(legend.sourceIds || []).size > 2 && <div>{[...new Set(legend.sourceIds || [])].slice(2, 4).map((s) => <div key={s}><SourceRef id={s} /></div>)}</div>}
                {cfg.overlayIgo && <div className="tiny" style={{ marginTop: 4 }}><span className="sw" style={{ border: `2px dashed ${pal.overlay}`, background: 'transparent' }} />Outline: {cfg.overlayIgo.replace('igo:', '').toUpperCase()} members</div>}
              </>
            )}
            {onPoints.map((oid) => <OverlayLegend key={oid} id={oid} data={ov.data?.overlays[oid]} error={ov.data?.errors[oid] || (ov.error && !ov.data ? ov.error.message : undefined)} loading={ov.loading} dark={dark}
              onOff={() => setMap({ points: onPoints.filter((x) => x !== oid) })}
              onSwitch={(to) => { setMap({ points: [...new Set(onPoints.map((x) => (x === oid ? to : x)))] }); setPinned((p) => (p && p.oid === oid ? { oid: to, pid: p.pid } : p)); }}
              onPick={(pt) => { setPinned({ oid, pid: pt.id }); setFly((f) => ({ id: `point:${oid}:${pt.id}`, coords: [pt.lon, pt.lat], n: (f?.n || 0) + 1 })); }} />)}
          </div>
        )}
      </div>
      {selected && <PreviewPane id={selected} data={preview.data} loading={preview.loading} error={preview.error?.message} onClose={() => select(null)} />}
    </div>
  );
}

/** The overlay a legend's comparison switch just turned on: its legend mounts afresh (keyed by overlay) and takes the keyboard focus back on its switch. */
let switchedTo: { id: string; at: number } | null = null;
/** The legend of one point overlay: what the colours and sizes mean, how many points, the source. */
function OverlayLegend({ id, data, error, loading, dark, onOff, onSwitch, onPick }: { id: string; data?: OverlayData; error?: string; loading: boolean; dark: boolean; onOff: () => void; onSwitch: (to: string) => void; onPick: (p: OverlayPoint) => void }) {
  const def = overlayDef(id);
  // The same points compared another way (the chokepoints: 2022–23 or a year earlier): one switch, one at a time.
  const variants = overlayVariants(id);
  const counts = new Map<string, number>();
  for (const p of data?.points || []) counts.set(p.level, (counts.get(p.level) || 0) + 1);
  return (
    <div className="ovLegend">
      <div className="ttl row" style={{ justifyContent: 'space-between', gap: 8 }}>
        <span>{data?.label || def?.label}{loading && data && <span className="muted"> · updating…</span>}</span>
        <button className="btn ghost sm" onClick={onOff} aria-label={`Hide ${def?.label || id}`} title="Hide these points">✕</button>
      </div>
      {variants.length > 1 && (
        <div className="row wrap tiny" style={{ gap: 6, alignItems: 'center', margin: '0 0 6px' }}>
          <span className="muted">Colours compare with</span>
          <div className="seg" role="group" aria-label="Colours compare with">
            {variants.map((o) => <button key={o.id} className={o.id === id ? 'on' : ''} aria-pressed={o.id === id} onClick={() => { if (o.id !== id) { switchedTo = { id: o.id, at: Date.now() }; onSwitch(o.id); } }}
              ref={(el) => { if (el && o.id === id && switchedTo?.id === id && Date.now() - switchedTo.at < 3000) { switchedTo = null; el.focus(); } }}>{o.switchLabel || o.label}</button>)}
          </div>
        </div>
      )}
      {error && !data ? <div className="err small">Points unavailable: {error}</div> : !data ? <div className="muted small">Loading…</div> : (
        <>
          {data.categories.map((c, i) => (
            <div className="lr" key={c.key}><span className="dotSw" style={{ background: overlayColor(def, c.key, dark, i) }} />{c.label}<span className="muted" style={{ marginLeft: 'auto', paddingLeft: 8 }}>{counts.get(c.key) || 0}</span></div>
          ))}
          {data.points.length > 0 && (
            <div className="ovTop" aria-label={`Most important of the ${data.label.toLowerCase()}`}>
              {data.points.slice(0, 3).map((p) => (
                <button key={p.id} className="linkish tiny" onClick={() => onPick(p)} title="Show on the map and open its details">{p.label}</button>
              ))}
            </div>
          )}
          {data.sizeLabel && <div className="tiny muted" style={{ marginTop: 4 }}>Dot size: {data.sizeLabel}</div>}
          {data.note && <div className="tiny muted" style={{ marginTop: 4 }}>{data.note}</div>}
          {data.stale && <div className="tiny" style={{ color: 'var(--warn)' }}>Provider unreachable — showing last cached copy.</div>}
          <div className="tiny muted" style={{ marginTop: 4 }}>{data.fetchedAt && <>Retrieved {fmtWhen(data.fetchedAt)} · </>}{[...new Set(data.sourceIds)].map((s) => <SourceRef key={s} id={s} />)}</div>
          {def?.page && <div className="tiny" style={{ marginTop: 2 }}><a href={def.page.path}>{def.page.label} →</a></div>}
        </>
      )}
    </div>
  );
}

/** Details of the dot that was clicked, kept open until closed. */
function PointCard({ p, overlayLabel, page, onClose, onOpen }: { p: OverlayPoint; overlayLabel: string; page?: { path: string; label: string }; onClose: () => void; onOpen: (id: string) => void }) {
  return (
    <div className="pointCard" role="dialog" aria-label={p.label}>
      <div className="row" style={{ justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
        <div className="tiny muted">{overlayLabel}</div>
        <button className="btn ghost sm" onClick={onClose} aria-label="Close">✕</button>
      </div>
      <div className="t">{p.label}</div>
      {p.when && <div className="small">{fmtWhen(p.when)}</div>}
      {p.detail && <div className="small muted" style={{ marginTop: 2 }}>{p.detail}</div>}
      <div className="tiny muted" style={{ marginTop: 6 }}><SourceRef id={p.sourceId} /></div>
      <div className="row" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
        {p.url && <a className="btn sm" href={p.url} target="_blank" rel="noopener noreferrer">Details at the source ↗</a>}
        {p.entityId && <button className="btn sm" onClick={() => onOpen(p.entityId!)}>Open profile</button>}
        {page && <a className="btn ghost sm" href={page.path}>{page.label}</a>}
      </div>
    </div>
  );
}
