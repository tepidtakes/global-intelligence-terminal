import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, invalidate, onSessionChange, sessionChanged } from './api';
import { adoptAppearance } from './appearance';

// ───────── storage helpers (per-viewer conveniences only) ─────────
export function load<T>(key: string, d: T): T { try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : d; } catch { return d; } }
export function save(key: string, v: any) { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode */ } }

// ───────── Auth ─────────
interface User { id: string; email: string; }
const AuthCtx = createContext<{ user: User | null | undefined; refresh: () => Promise<User | null>; logout: () => Promise<void> }>({ user: undefined, refresh: async () => null, logout: async () => {} });
export const useAuth = () => useContext(AuthCtx);

// ───────── Map config (survives navigation, persisted per viewer) ─────────
export interface MapConfig {
  fill: string;
  igos: string[];
  igoYear: string | null;
  overlayIgo: string | null;
  year: string | null;
  classify: 'quantile' | 'equal' | 'log';
  showCities: boolean;
  showAdmin: boolean;
  /** Point overlays drawn over the layer (src/map/overlays.ts), e.g. ['quakes']. */
  points: string[];
}
export const DEFAULT_MAP: MapConfig = { fill: 'wb:NY.GDP.PCAP.CD', igos: ['igo:nato'], igoYear: null, overlayIgo: null, year: null, classify: 'quantile', showCities: true, showAdmin: true, points: [] };
export interface MapView { center: [number, number]; zoom: number; }

interface AppState {
  map: MapConfig; setMap: (p: Partial<MapConfig>) => void;
  selected: string | null; select: (id: string | null, opts?: { fly?: boolean }) => void;
  flyRequest: { id: string; n: number } | null;
  viewRef: React.MutableRefObject<MapView>;
  compare: string[]; toggleCompare: (id: string) => void; clearCompare: () => void;
  theme: 'system' | 'light' | 'dark'; setTheme: (t: 'system' | 'light' | 'dark') => void;
  toast: (msg: string) => void;
  /** The loaded entity: the last one opened in this window (or pane). A function code typed alone
   *  acts on it, as in "DEU DES" then just "BUDG". */
  loaded: LoadedEntity | null; load: (e: LoadedEntity | null) => void;
}
export interface LoadedEntity { id: string; type: string; name: string; flag?: string; iso3?: string; }
const AppCtx = createContext<AppState>(null as any);
export const useApp = () => useContext(AppCtx);

export function Providers({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const refresh = useCallback(async () => { let u: User | null = null; try { u = await api<User | null>('/auth/me'); } catch { /* treated as signed out */ } setUser(u); return u; }, []);
  const userRef = useRef(user);
  userRef.current = user;
  const logout = useCallback(async () => { await api('/auth/logout', { method: 'POST' }); setUser(null); invalidate(''); sessionChanged(); }, []);
  useEffect(() => { refresh(); }, [refresh]);
  // Signed in or out in another window of this browser, or the server no longer knows this session:
  // check who is signed in and, if that changed, drop what the page holds, so nothing private
  // outlives its session.
  useEffect(() => onSessionChange(() => {
    const before = userRef.current?.id || null;
    void refresh().then((u) => { if ((u?.id || null) !== before) invalidate(''); });
  }), [refresh]);

  const [map, setMapState] = useState<MapConfig>(() => ({ ...DEFAULT_MAP, ...load('git.map', {}) }));
  const setMap = useCallback((p: Partial<MapConfig>) => setMapState((m) => { const n = { ...m, ...p }; save('git.map', n); return n; }), []);
  const [selected, setSelected] = useState<string | null>(() => load('git.selected', null));
  const [flyRequest, setFly] = useState<{ id: string; n: number } | null>(null);
  const select = useCallback((id: string | null, opts: { fly?: boolean } = {}) => {
    setSelected(id); save('git.selected', id);
    if (id && opts.fly) setFly((f) => ({ id, n: (f?.n || 0) + 1 }));
  }, []);
  const viewRef = useRef<MapView>(load('git.view', { center: [10, 25], zoom: 1.6 }));
  const [compare, setCompare] = useState<string[]>(() => load('git.compare', []));
  const toggleCompare = useCallback((id: string) => setCompare((c) => { const n = c.includes(id) ? c.filter((x) => x !== id) : [...c, id].slice(-6); save('git.compare', n); return n; }), []);
  const clearCompare = useCallback(() => { setCompare([]); save('git.compare', []); }, []);

  const [theme, setThemeState] = useState<'system' | 'light' | 'dark'>(() => load('git.theme', 'system'));
  const setTheme = useCallback((t: 'system' | 'light' | 'dark') => {
    setThemeState(t); save('git.theme', t);
    if (user) api('/prefs', { method: 'PUT', body: { theme: t } }).catch(() => {});
  }, [user]);
  useEffect(() => {
    const el = document.documentElement;
    if (theme === 'system') el.removeAttribute('data-theme'); else el.setAttribute('data-theme', theme);
    window.dispatchEvent(new Event('git-theme'));
  }, [theme]);
  // Pull persisted preferences once signed in.
  useEffect(() => {
    if (!user) return;
    api('/prefs').then((p) => { if (p?.theme && p.theme !== theme) { setThemeState(p.theme); save('git.theme', p.theme); } if (p?.map) setMap(p.map); if (p?.appearance) adoptAppearance(p.appearance); }).catch(() => {});
    { const zone = Intl.DateTimeFormat().resolvedOptions().timeZone; const k = `git.today.zone.${user.id}`; let told = ''; try { told = localStorage.getItem(k) || ''; } catch { /* private mode */ } if (zone && zone !== told) api<{ changed?: boolean }>('/today/zone', { method: 'POST', body: { zone } }).then((r) => { try { localStorage.setItem(k, zone); } catch { /* private mode */ } if (r?.changed) invalidate('/today'); }).catch(() => {}); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  // Kept per window: each workspace pane (an iframe with its own name) has its own.
  const loadedKey = `git.loaded.${typeof window !== 'undefined' && window.name ? window.name : 'main'}`;
  const [loaded, setLoaded] = useState<LoadedEntity | null>(() => { try { return JSON.parse(sessionStorage.getItem(loadedKey) || 'null'); } catch { return null; } });
  const loadEntity = useCallback((e: LoadedEntity | null) => {
    setLoaded((cur) => (cur?.id === e?.id ? cur : e));
    try { if (e) sessionStorage.setItem(loadedKey, JSON.stringify(e)); else sessionStorage.removeItem(loadedKey); } catch { /* private mode */ }
  }, [loadedKey]);

  const [toastMsg, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number>();
  const toast = useCallback((m: string) => { setToast(m); clearTimeout(toastTimer.current); toastTimer.current = window.setTimeout(() => setToast(null), 2600); }, []);

  const value = useMemo(() => ({ map, setMap, selected, select, flyRequest, viewRef, compare, toggleCompare, clearCompare, theme, setTheme, toast, loaded, load: loadEntity }),
    [map, setMap, selected, select, flyRequest, compare, toggleCompare, clearCompare, theme, setTheme, toast, loaded, loadEntity]);
  return (
    <AuthCtx.Provider value={{ user, refresh, logout }}>
      <AppCtx.Provider value={value}>
        {children}
        {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
      </AppCtx.Provider>
    </AuthCtx.Provider>
  );
}

/** Resolve whether dark mode is currently active (for map/chart colors). */
export function useIsDark() {
  const get = () => {
    const t = document.documentElement.getAttribute('data-theme');
    if (t) return t === 'dark';
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  };
  const [dark, setDark] = useState(get);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const on = () => setDark(get());
    mq.addEventListener('change', on); window.addEventListener('git-theme', on);
    return () => { mq.removeEventListener('change', on); window.removeEventListener('git-theme', on); };
  }, []);
  return dark;
}
