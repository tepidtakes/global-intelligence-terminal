// Keys and terms that some sources need: a free API key the provider asks each user to get, or terms
// each user must accept first. A module that reads such a source registers it here, and the Data
// page's keys card lists every one: whether it is set (never its value), what it unlocks, what is
// missing without it, and where to get it. Where the data would be, the feature shows needsKey().
export interface KeySpec {
  /** The environment variable that holds it. */
  env: string;
  /** What it is, in a few words ("US Census Bureau API key"). */
  label: string;
  /** True when the data cannot be read at all without it (not just a fuller or faster version). */
  required: boolean;
  /** What it unlocks, in one sentence. */
  unlocks: string;
  /** Where to get it (a sign-up page or the provider's terms). */
  signup: string;
  /** "key" (an API key) or "terms" (a switch set once the terms are accepted). Default "key". */
  kind?: 'key' | 'terms';
  /** For a switch the app itself can turn on (kept in its own store, not only the environment): whether it is on now. */
  isOn?: () => boolean;
}
const keys = new Map<string, KeySpec>();
/** Each module registers the keys it reads. Registering a variable again (a second module that reads
 *  it) keeps one entry: the first label and sign-up page, required if either needs it, and both
 *  sentences of what it unlocks. */
export function registerKey(k: KeySpec) {
  const had = keys.get(k.env);
  if (!had) { keys.set(k.env, { ...k }); return; }
  const unlocks = had.unlocks.includes(k.unlocks.trim()) ? had.unlocks : `${had.unlocks} ${k.unlocks.trim()}`;
  keys.set(k.env, { ...had, required: had.required || k.required, unlocks });
}
export const keySet = (env: string) => !!String(process.env[env] ?? '').trim();
/** The sentence a feature shows where data that needs a key would be. */
export function needsKey(env: string) {
  const k = keys.get(env);
  const host = k ? k.signup.replace(/^https?:\/\//, '').replace(/\/$/, '') : '';
  if (k?.kind === 'terms') return `Off until its terms are accepted: set ${env}=1 once you have (${host})`;
  return `Needs ${env}${k ? ` (free: ${host})` : ''}`;
}
/** Every registered key: set or not, never the value. */
export function keysStatus() {
  return [...keys.values()].map(({ isOn, ...k }) => ({ ...k, kind: k.kind ?? 'key', set: isOn ? isOn() : keySet(k.env) })).sort((a, b) => Number(b.required) - Number(a.required) || a.env.localeCompare(b.env));
}
