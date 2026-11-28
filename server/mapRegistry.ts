// Map layers and point overlays that feature modules register, so a new feature adds its own
// map views without editing the map routes in server/index.ts.
//
//   • A layer colours countries (GET /api/map/layer/:layer). Registered layers are consulted before
//     the built-in ones; the payload has the same shape (kind, label, unit, values by ISO3…).
//   • An overlay draws points on top of any layer (GET /api/map/overlays?ids=a,b): earthquakes,
//     disaster alerts, shipping chokepoints, conflict events. Several can be on at once.

/** One point on the map. Every point carries the source it comes from. */
export interface MapPoint {
  /** Stable within the overlay (the provider's own id where it has one). */
  id: string;
  lon: number;
  lat: number;
  /** One line, e.g. "M 6.1 · 45 km SW of Hualien". */
  label: string;
  /** A key of the overlay's `categories`; decides the colour. */
  level: string;
  /** What the radius measures (the overlay names it in `sizeLabel`); absent = the smallest dot. */
  size?: number;
  /** When it happened or was observed: ISO date or date-time. */
  when?: string;
  /** A short second line. */
  detail?: string;
  /** The provider's own page for this point. */
  url?: string;
  /** A terminal entity that a click opens (country:JPN, …). */
  entityId?: string;
  /** Countries it concerns, by ISO3. */
  iso3?: string[];
  sourceId: string;
}

export interface OverlayPayload {
  id: string;
  label: string;
  /** Drawn and listed in this order; the client gives each key its colour. */
  categories: { key: string; label: string }[];
  /** Most important first (the legend lists the first few, which keyboard users can open). */
  points: MapPoint[];
  /** What `size` measures, e.g. "magnitude"; absent when points have no size. */
  sizeLabel?: string;
  /** How sizes map to radius: 'linear' for magnitudes and scores, 'sqrt' (default) for counts. */
  sizeScale?: 'linear' | 'sqrt';
  sourceIds: string[];
  fetchedAt?: string;
  stale?: boolean;
  /** What the points are and what they leave out, in a sentence or two. */
  note?: string;
}

type OverlayFn = () => Promise<OverlayPayload>;
const overlays = new Map<string, OverlayFn>();

/** Register a point overlay. Ids are short words (`quakes`, `chokepoints`); one id, one overlay. */
export function registerOverlay(id: string, fn: OverlayFn) {
  if (!/^[a-z][a-z0-9-]{1,30}$/.test(id)) throw new Error(`Overlay id “${id}” must be a short lowercase word`);
  if (overlays.has(id)) throw new Error(`Overlay “${id}” is registered twice`);
  overlays.set(id, fn);
}
export const overlayIds = () => [...overlays.keys()];

/** Several overlays at once. One that fails is reported in `errors` and does not stop the others. */
export async function overlaysData(ids: string[]) {
  const wanted = [...new Set(ids)].filter((id) => overlays.has(id)).slice(0, 8);
  const unknown = [...new Set(ids)].filter((id) => !overlays.has(id));
  const out: Record<string, OverlayPayload> = {}; const errors: Record<string, string> = {};
  await Promise.all(wanted.map(async (id) => {
    try { out[id] = await overlays.get(id)!(); } catch (e: any) { errors[id] = String(e?.message || e).slice(0, 200); }
  }));
  for (const id of unknown) errors[id] = `No map overlay is called “${id}”`;
  return { overlays: out, errors };
}

type LayerFn = (layer: string, query: Record<string, string | undefined>) => Promise<unknown>;
const layers: { match: (layer: string) => boolean; fn: LayerFn }[] = [];

/** Register a country-colouring layer. A string matches that id and `id:anything`. */
export function registerLayer(match: string | ((layer: string) => boolean), fn: LayerFn) {
  layers.push({ match: typeof match === 'string' ? (l) => l === match || l.startsWith(`${match}:`) : match, fn });
}

/** The registered layer's payload, or undefined when no registered layer has this id. */
export async function registeredLayer(layer: string, query: Record<string, string | undefined>) {
  for (const h of layers) if (h.match(layer)) return h.fn(layer, query);
  return undefined;
}

/** Point coordinates that are numbers and on the globe. */
export const validLonLat = (lon: unknown, lat: unknown): lon is number =>
  typeof lon === 'number' && typeof lat === 'number' && Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90;
