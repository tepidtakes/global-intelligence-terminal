// The words the pages use for where a war's sides come from and for the war job's state
// (server/wars.ts: `SidesFrom` on each war, `warSidesStatus()`). Pure, so the offline checks read them.
import { ago } from '../../format';

/** The article and revision a war's sides were read from (server/wars.ts `SidesFrom`). */
export interface SidesFromView { title: string; url: string; revid: number; revisedAt: string; readAt: string; checkedAt: string; stale?: string; partial?: string; template?: { title: string; url: string } }
/** The war job's state as the pages read it (server/wars.ts `warSidesStatus`). */
export interface SidesStatus { state: string; lastOkAt?: string; fetchedAt?: string; newest?: string; detail?: string; waitingOn?: { id: string; label: string }; oldList?: boolean }

/** "7 Dec 2026, 18:46 UTC"; `short` leaves out the year when it is this year ("8 Dec, 19:52 UTC"). */
export function utcAt(iso: string, short = false) {
  const d = new Date(iso);
  if (isNaN(+d)) return iso;
  const year = !short || d.getUTCFullYear() !== new Date().getUTCFullYear();
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' })}, ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'UTC' })} UTC`;
}

/** The reason inside the war job's detail ("Could not check the war articles for edits (…)", "36 articles
 *  not checked or not read (…): …"), without the counts and sentences around it; else the whole detail. */
export function reasonOf(detail?: string) {
  const d = String(detail || '');
  const m = d.match(/(?:Could not check the war articles for edits|Could not read the war articles|articles not checked or not read) \((.+?)\)(?=[.:;]|$)/);
  return (m ? m[1] : d).replace(/\.$/, '');
}

/** The war job's state in one sentence, for every state the scheduler gives (waiting, running with and
 *  without an earlier success, ok, stale copy, retrying, failed, overdue, frozen): why sides are missing,
 *  or how current they are. */
export function sidesStatusLine(ss?: SidesStatus | null) {
  const detail = reasonOf(ss?.detail);
  if (!ss || ss.state === 'waiting') {
    return ss?.oldList ? 'Sides: waiting for the conflict list to be read again (the copy held is from before this version and has no links to the wars inside each conflict); they follow within a minute of it.'
      : 'Sides: waiting for the conflict list; they follow within a minute of it.';
  }
  if (ss.state === 'running' && !ss.lastOkAt) return 'Sides: being read from each war’s Wikipedia article…';
  if (ss.state === 'ok' || ss.state === 'running') return `Sides checked against each war’s Wikipedia article ${ago(ss.fetchedAt || ss.lastOkAt)} (every 3 hours; only edited articles are read again).`;
  // Failed with no earlier success: no reading is held, so there is no last reading to show.
  if (ss.state === 'failed') return `Sides could not be read yet (${detail}); the terminal tries again on its own.`;
  // Frozen: the check ran, but no article in use shows an edit for over a week (its detail is the run's counts, not a failure).
  if (ss.state === 'frozen') return `Sides checked against each war’s Wikipedia article ${ago(ss.fetchedAt || ss.lastOkAt)}, but none of the articles shows an edit ${ss.newest ? `since ${utcAt(ss.newest)}` : 'for over a week'}, which is unusual: the check may be stuck. Each war shows its last reading, with its date.`;
  return `Sides could not all be checked (${detail}). Each war shows its last reading, with its date.`;
}
/** Whether the job's state explains missing sides (nothing read yet), as against sides that are shown. */
export const sidesNotReadYet = (ss?: SidesStatus | null) => !ss || ss.state === 'waiting' || ss.state === 'failed' || (ss.state === 'running' && !ss.lastOkAt);

/** The conflict list's state (`liveStatus.conflicts`) as the Conflicts page says it: when the copy shown
 *  was read from Wikipedia (not when the terminal last loaded it), whether it is an older copy, and why
 *  the list could not be read. */
export function listLine(st?: { ok?: boolean; at?: string; fetchedAt?: string; stale?: boolean; detail?: string } | null) {
  if (!st) return 'The list has not been loaded since the terminal started.';
  if (!st.ok) return `The list could not be read (${st.detail})${st.fetchedAt ? `; the copy read ${ago(st.fetchedAt)} is shown` : ''}.`;
  return `List read ${ago(st.fetchedAt || st.at)}${st.stale ? ' (an older copy: the terminal tries again on its own)' : ''}.`;
}
