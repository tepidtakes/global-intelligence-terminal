// Natural hazards on the map. First overlay: earthquakes of magnitude 4.5 and above in the past
// seven days, from the USGS real-time GeoJSON feed (public domain, updated every minute).
import { cached, fetchJson, nameProvider } from './cache.js';
import { registerOverlay, validLonLat, type MapPoint, type OverlayPayload } from './mapRegistry.js';

export const QUAKE_FEED = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/4.5_week.geojson';
export const QUAKE_CACHE_KEY = 'usgs:quakes:4.5_week';

export const QUAKE_BANDS = [
  { key: 'm7', label: 'Magnitude 7 or more', min: 7 },
  { key: 'm6', label: 'Magnitude 6 to 6.9', min: 6 },
  { key: 'm5', label: 'Magnitude 5 to 5.9', min: 5 },
  { key: 'm45', label: 'Magnitude 4.5 to 4.9', min: -Infinity },
];

/** Points from a USGS GeoJSON feed, largest first. Features without a position or magnitude are skipped. */
export function parseQuakes(geo: any): MapPoint[] {
  const out: MapPoint[] = [];
  for (const f of Array.isArray(geo?.features) ? geo.features : []) {
    const p = f?.properties || {};
    const [lon, lat, depth] = Array.isArray(f?.geometry?.coordinates) ? f.geometry.coordinates : [];
    if (!validLonLat(lon, lat) || typeof p.mag !== 'number' || !Number.isFinite(p.mag)) continue;
    const mag: number = p.mag;
    const level = QUAKE_BANDS.find((b) => mag >= b.min)!.key;
    const bits = [
      typeof depth === 'number' && Number.isFinite(depth) ? `${Math.round(depth)} km deep` : null,
      typeof p.alert === 'string' && p.alert ? `USGS PAGER impact alert: ${p.alert}` : null,
      // USGS sets this flag for large events in ocean regions; it does not mean a tsunami occurred.
      p.tsunami === 1 ? 'Ocean event: check official tsunami warnings' : null,
      p.status === 'reviewed' ? 'Reviewed by a seismologist' : 'Automatic solution, may be revised',
    ].filter(Boolean);
    out.push({
      id: String(f.id ?? `${lon},${lat},${p.time}`),
      lon, lat,
      label: `M ${mag.toFixed(1)} · ${typeof p.place === 'string' && p.place ? p.place : 'location not given'}`,
      level, size: mag,
      when: Number.isFinite(p.time) ? new Date(p.time).toISOString() : undefined,
      detail: bits.join(' · '),
      url: typeof p.url === 'string' && /^https:\/\/earthquake\.usgs\.gov\//.test(p.url) ? p.url : undefined,
      sourceId: 'usgs-earthquakes',
    });
  }
  return out.sort((a, b) => (b.size ?? 0) - (a.size ?? 0));
}

export async function quakeOverlay(): Promise<OverlayPayload> {
  const r = await cached(QUAKE_CACHE_KEY, 600, () => fetchJson(QUAKE_FEED));
  const points = parseQuakes(r.data);
  const big = points.filter((p) => (p.size ?? 0) >= 6).length;
  return {
    id: 'quakes',
    label: 'Earthquakes, past 7 days',
    categories: QUAKE_BANDS.map(({ key, label }) => ({ key, label })),
    points, sizeLabel: 'magnitude', sizeScale: 'linear',
    sourceIds: ['usgs-earthquakes'], fetchedAt: r.fetchedAt, stale: r.stale,
    note: `${points.length} earthquakes of magnitude 4.5 or more${big ? `, ${big} of 6 or more` : ''}. USGS updates the feed every minute; recent magnitudes and locations are automatic and may be revised.`,
  };
}

registerOverlay('quakes', quakeOverlay);
nameProvider('usgs', 'USGS earthquake feed', 'usgs-earthquakes');
