// How the map writes a point's time: the local date and time, and how long ago.

/** "28 Nov 2026, 03:46 (2 h ago)"; a bare date (2026-11-20) is written without a time. */
export function fmtWhen(iso: string, now = Date.now()): string {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(iso);
  const t = Date.parse(dateOnly ? `${iso}T00:00:00` : iso);
  if (!Number.isFinite(t)) return iso;
  const d = new Date(t);
  const text = dateOnly
    ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
    : d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  if (dateOnly) return text;
  const mins = Math.round((now - t) / 60000);
  const ago = mins < 0 ? null : mins < 60 ? `${mins} min ago` : mins < 48 * 60 ? `${Math.round(mins / 60)} h ago` : `${Math.round(mins / 1440)} days ago`;
  return ago ? `${text} (${ago})` : text;
}
