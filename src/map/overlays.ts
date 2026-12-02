// Point overlays: things that happen at a place (earthquakes, disaster alerts, chokepoints,
// conflict events), drawn as dots on top of whichever layer colours the countries. The server
// side registers each overlay in server/mapRegistry.ts; this file says how it looks.
//
// Colours follow meaning, like the layers: severity runs pale → dark and yellow → red, so the
// order still reads without colour (dot size carries the magnitude as well).

export interface OverlayDef {
  id: string;
  label: string;
  hint: string;
  keywords?: string;
  /** Colour per category key: one colour, or [light theme, dark theme]. */
  colors: Record<string, string | [string, string]>;
  /** Where the full list lives, if a page shows it. */
  page?: { path: string; label: string };
  /** The overlay this one is a variant of: the same points compared another way. The panel lists only
   *  the main one; the legend switches between them (one at a time). */
  variantOf?: string;
  /** This overlay's words on the legend's switch, after "Colours compare with" ("2022–23", "a year earlier"). */
  switchLabel?: string;
}

/** The chokepoints' colours, the same whichever comparison they show. */
const CHOKEPOINT_COLORS: OverlayDef['colors'] = { down50: ['#a8201a', '#cf3a36'], down15: ['#e8743b', '#d58a1f'], flat: ['#8c8b85', '#8f8e88'], up15: ['#1d63c4', '#4a95ec'], nocmp: ['#d6d5ce', '#3f3f3c'] };

export const OVERLAYS: OverlayDef[] = [
  { id: 'quakes', label: 'Earthquakes (past 7 days)', hint: 'Magnitude 4.5 and above, from the USGS real-time feed. Dot size and colour follow magnitude.', keywords: 'earthquake earthquakes quake seismic tremor usgs hazard hazards disaster',
    colors: { m7: ['#7f1d1d', '#fca5a5'], m6: ['#c2410c', '#fb923c'], m5: ['#d97706', '#fbbf24'], m45: ['#ca8a04', '#fde68a'] } },
  { id: 'chokepoints', label: 'Shipping chokepoints (ships a day)', hint: 'The 28 sea passages IMF PortWatch tracks: ships a day over the last 7 days against the same days of 2022–23, before the Red Sea and Hormuz disruptions (the legend switches to a year earlier). Red and orange = fewer ships, grey = little change, blue = more; dot size = ships a day.', keywords: 'shipping ships lanes chokepoint chokepoints strait straits canal suez panama hormuz malacca bosporus gibraltar maritime vessels transits portwatch',
    colors: CHOKEPOINT_COLORS, page: { path: '/shipping', label: 'All chokepoints' }, switchLabel: '2022–23' },
  { id: 'chokepoints-yoy', label: 'Shipping chokepoints against a year earlier', hint: 'The same chokepoints, coloured by ships a day over the last 7 days against the same days a year earlier.', variantOf: 'chokepoints', switchLabel: 'a year earlier',
    colors: CHOKEPOINT_COLORS, page: { path: '/shipping', label: 'All chokepoints' } },
  { id: 'disasters', label: 'Disaster alerts (GDACS)', hint: 'Earthquakes, cyclones, floods, volcanoes, droughts and forest fires with a GDACS alert: Red and Orange ones going on or from the past 30 days, Green ones going on now. Automated estimates, not official warnings.', keywords: 'disaster disasters alert alerts gdacs cyclone cyclones hurricane typhoon flood floods drought droughts volcano volcanoes eruption wildfire wildfires emergency humanitarian',
    colors: { red: ['#c81e1e', '#ff6b6b'], orange: ['#e8590c', '#ffa94d'], green: ['#2b8a3e', '#69db7c'] }, page: { path: '/hazards', label: 'All disaster alerts' } },
];

export const overlayDef = (id: string) => OVERLAYS.find((o) => o.id === id);
/** An overlay and its variants (the main one first): the legend's switch offers them, one at a time. */
export const overlayVariants = (id: string) => { const main = overlayDef(id)?.variantOf || id; return OVERLAYS.filter((o) => o.id === main || o.variantOf === main); };

const FALLBACK: [string, string][] = [['#6250d6', '#9085e9'], ['#1d8399', '#4fb0c2'], ['#a35d3d', '#c97b52'], ['#5d6b78', '#8c99a5']];

/** The colour of a category in the current theme. Unknown keys get a neutral fallback by position. */
export function overlayColor(def: OverlayDef | undefined, key: string, dark: boolean, index = 0): string {
  const c = def?.colors[key] ?? FALLBACK[index % FALLBACK.length];
  return Array.isArray(c) ? c[dark ? 1 : 0] : c;
}

/** Dot radius in pixels at mid zoom: 4 without a size, else 3.5–12 across the overlay's own range. */
export function radiusFor(size: number | undefined, min: number, max: number, scale: 'linear' | 'sqrt' = 'sqrt'): number {
  if (size == null || !Number.isFinite(size)) return 4;
  const span = max - min;
  const t = span > 0 ? Math.min(1, Math.max(0, (size - min) / span)) : 1;
  return +(3.5 + 8.5 * (scale === 'linear' ? t : Math.sqrt(t))).toFixed(2);
}

/** The overlay that words name best ("earthquakes", "quakes"), for MAP <words> when no layer fits. */
export function overlayByWords(words: string): OverlayDef | undefined {
  const toks = words.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (!toks.length) return undefined;
  return OVERLAYS.find((o) => toks.every((t) => `${o.id} ${o.label} ${o.keywords || ''}`.toLowerCase().split(/[^a-z0-9]+/).some((w) => w.startsWith(t))));
}

/** The server's payload for one overlay (see server/mapRegistry.ts). */
export interface OverlayPoint { id: string; lon: number; lat: number; label: string; level: string; size?: number; when?: string; detail?: string; url?: string; entityId?: string; iso3?: string[]; sourceId: string; }
export interface OverlayData { id: string; label: string; categories: { key: string; label: string }[]; points: OverlayPoint[]; sizeLabel?: string; sizeScale?: 'linear' | 'sqrt'; sourceIds: string[]; fetchedAt?: string; stale?: boolean; note?: string; }
