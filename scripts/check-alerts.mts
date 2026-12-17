// Offline checks for alerts: matching a change against a rule (entities, importance, kinds, market
// thresholds, rules for "anything of these kinds"), producers' silent first run, which webhook hosts
// are allowed, and deliveries that reach the owner with nobody involved: ntfy as JSON, retries until a
// 2xx answer (Retry-After honoured), every pending alert sent (ten to a message, a digest past the
// daily budget), the destination's own answer shown, the default rule, news stories alerted once per
// rule, entities attached later, and the upgrade from earlier versions.
// Run: npm run check:alerts
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

// A pinned clock the checks move themselves: retries and budgets are judged on it.
const RealDate = Date; const T0 = RealDate.parse('2026-12-01T09:00:00Z'); let clock = T0;
class PinnedDate extends RealDate { constructor(...a: any[]) { if (a.length) super(...(a as [any])); else super(clock); } static now() { return clock; } }
(globalThis as any).Date = PinnedDate;

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-alerts-check-'));
delete process.env.TERMINAL_PUBLIC_URL;
// Nothing here may reach the network: requests go to `answer`, which a check sets; unset, they fail loudly.
type Call = { url: string; method: string; headers: Record<string, string>; body: string };
const calls: Call[] = [];
/** Every Slack text this suite posts or builds: the invariant at the end holds for each. */
const slackTexts: string[] = [];
let answer: ((c: Call) => Response) | null = null;
globalThis.fetch = (async (u: any, init: any = {}) => {
  const headers: Record<string, string> = {}; new Headers(init.headers).forEach((v, k) => { headers[k] = v; }); // a header fetch would refuse throws here too
  const c = { url: String(u), method: init.method || 'GET', headers, body: String(init.body ?? '') }; calls.push(c);
  if (c.url.startsWith('https://hooks.slack.com/')) { try { slackTexts.push(String(JSON.parse(c.body).text)); } catch { slackTexts.push(c.body); } }
  if (!answer) throw new Error(`offline check: no network (${u})`);
  return answer(c);
}) as typeof fetch;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);

let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const MIN = 60_000, HOUR = 3600_000, DAY = 86400_000;

const DB = await imp('server/db.ts');
// A change feed from before a change could belong to one reader: no owner column (changes.ts adds it).
DB.db.exec('CREATE TABLE change_feed (key TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, detail TEXT, url TEXT, source_id TEXT, quality TEXT, importance INTEGER NOT NULL, magnitude REAL, grp TEXT, at TEXT NOT NULL, created_at TEXT NOT NULL)');
const CH = await imp('server/changes.ts');
const SC = await imp('server/schedule.ts');
const iso = (ms: number) => new RealDate(ms).toISOString();

// ───────────────────────── An outbox from an earlier version ─────────────────────────
// Before alerts.ts loads: tables as earlier versions made them, with a failed ntfy delivery marked
// "sent" (its title header was refused) and an alert about a story recorded under its old key.
DB.db.exec(`
CREATE TABLE alert_rules (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, config TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE alert_events (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, rule_id TEXT, change_key TEXT NOT NULL, created_at TEXT NOT NULL, read_at TEXT, UNIQUE(user_id, change_key));
CREATE TABLE alert_outbox (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, rule_id TEXT NOT NULL, change_key TEXT NOT NULL, created_at TEXT NOT NULL, sent_at TEXT, error TEXT);`);
const addUser = (id: string) => DB.run('INSERT INTO users (id, email, password_hash, created_at) VALUES (?,?,?,?)', id, `${id}@example.org`, 'x', iso(clock));
addUser('u0');
const ntfyRule = (id: string, user: string, name: string, config: any) => DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', id, user, name, JSON.stringify(config), iso(clock), iso(clock));
ntfyRule('r0', 'u0', 'Ukraine — big moves', { entities: ['country:UKR'], minImportance: 5, webhook: { url: 'https://ntfy.sh/old-topic', format: 'ntfy' } });
const change = (o: any) => ({ key: `k${Math.random()}`, kind: 'tariff', entityIds: ['country:IND'], title: 't', sourceId: 'census-trade', quality: 'official', importance: 7, at: iso(clock), ...o });
CH.recordChange(change({ key: 'news:0123456789abcdef', kind: 'news', entityIds: ['country:UKR'], title: 'Old story', importance: 6 }));
CH.recordChange(change({ key: 'old:ntfy', kind: 'conflict', entityIds: ['country:UKR'], title: 'Front line moves', importance: 7 }));
DB.run("INSERT INTO alert_events (id, user_id, rule_id, change_key, created_at) VALUES ('e0', 'u0', 'r0', 'news:0123456789abcdef', ?)", iso(clock - HOUR));
const bytestring = 'Cannot convert argument to a ByteString because the character at index 4 has a value of 8212 which is greater than 255.';
DB.run('INSERT INTO alert_outbox (id, user_id, rule_id, change_key, created_at, sent_at, error) VALUES (?,?,?,?,?,?,?)', 'o-recent', 'u0', 'r0', 'old:ntfy', iso(clock - HOUR), iso(clock - HOUR), bytestring);
DB.run('INSERT INTO alert_outbox (id, user_id, rule_id, change_key, created_at, sent_at, error) VALUES (?,?,?,?,?,?,?)', 'o-removed', 'u0', 'r0', 'old:ntfy', iso(clock - HOUR), iso(clock - HOUR), 'rule removed');
DB.run('INSERT INTO alert_outbox (id, user_id, rule_id, change_key, created_at, sent_at, error) VALUES (?,?,?,?,?,?,?)', 'o-old', 'u0', 'r0', 'old:ntfy', iso(clock - 3 * DAY), iso(clock - 3 * DAY), 'HTTP 500');
// Earlier versions recorded a failing delivery as a public change naming its owner's rules: another
// reader's default rule heard it (their inbox) and their phone rule queued it.
addUser('u-leak');
const leakKey = 'source:delivery-failing:ntfy.sh:0123456789ab:2026-11-30T08:00:00.000Z';
CH.recordChange(change({ key: leakKey, kind: 'source', entityIds: [], sourceId: 'terminal-audit', quality: 'live', title: 'Alert deliveries to ntfy.sh have failed for an hour: HTTP 502', detail: 'Failing since 2026-11-30 08:00 UTC (rule “Someone else’s private watch”).', importance: 6 }));
DB.run("INSERT INTO alert_events (id, user_id, rule_id, change_key, created_at) VALUES ('e-leak', 'u-leak', 'r-leak', ?, ?)", leakKey, iso(clock - HOUR));
DB.run('INSERT INTO alert_outbox (id, user_id, rule_id, change_key, created_at) VALUES (?,?,?,?,?)', 'o-leak', 'u-leak', 'r-leak', leakKey, iso(clock - HOUR));
CH.kvSet('alerts:dest:ntfy.sh:0123456789ab', { sent: [], failingSince: clock - 2 * HOUR, failingRecorded: true, rules: ['Someone else’s private watch'] });

const AL = await imp('server/alerts.ts');
const C = await imp('server/data/curated.ts');
for (const [k, l, i] of [['shipping', 'Shipping disruptions', '🚢'], ['hazard', 'Disaster alerts', '🌋']]) if (!CH.CHANGE_KINDS[k]) CH.registerChangeKind(k, l, i);

console.log('\nUpgrade from an earlier version');
const ob = (id: string) => DB.get('SELECT * FROM alert_outbox WHERE id = ?', id);
ok(ob('o-recent').sent_at === null && ob('o-recent').attempts === 1 && ob('o-recent').last_error === bytestring, 'a delivery of the last 24 hours marked sent although it failed is queued again', ob('o-recent'));
ok(ob('o-removed').sent_at && ob('o-old').sent_at, 'a delivery whose rule was removed, or older than 24 hours, stays as it was');
ok(DB.get("SELECT grp FROM alert_matches WHERE rule_id = 'r0' AND change_key = 'news:0123456789abcdef'")?.grp === 'news:0123456789abcdef', 'the inbox becomes the rules’ matches; a story alerted under its old key keeps its group');
const upgradeBody: string[] = [];
answer = (c) => { upgradeBody.push(c.body); return new Response('{"id":"x"}', { status: 200 }); };
await AL.flushOutbox();
ok(ob('o-recent').sent_at && calls.at(-1)?.url === 'https://ntfy.sh/' && JSON.parse(upgradeBody.at(-1) || '{}').topic === 'old-topic', 'the queued ntfy alert is delivered by the next run', { sent: ob('o-recent').sent_at, url: calls.at(-1)?.url });
CH.recordChange(change({ key: 'news:0123456789abcdef:4+', kind: 'news', grp: 'news:0123456789abcdef', magnitude: 4, entityIds: ['country:UKR'], title: 'Old story, now everywhere', importance: 7 }));
ok(!DB.get("SELECT 1 AS x FROM alert_events WHERE change_key = 'news:0123456789abcdef:4+'"), 'the same story reaching four outlets after the upgrade does not alert that rule again');
DB.run("UPDATE alert_rules SET enabled = 0 WHERE id = 'r0'"); AL.invalidateRules();
ok((DB.all('PRAGMA table_info(change_feed)') as any[]).some((c) => c.name === 'owner') && DB.get("SELECT owner FROM change_feed WHERE key = 'old:ntfy'")?.owner === null, 'the change feed gains an owner column; earlier changes stay public');
ok(!DB.get('SELECT 1 AS x FROM change_feed WHERE key = ?', leakKey) && !DB.get("SELECT 1 AS x FROM alert_events WHERE id = 'e-leak'") && !DB.get('SELECT 1 AS x FROM alert_matches WHERE change_key = ?', leakKey) && !DB.get("SELECT 1 AS x FROM alert_outbox WHERE id = 'o-leak'"),
  'the upgrade removes an earlier public delivery notice, with the inbox row another reader got, its match and its queued delivery');
const legacyDest = CH.kvGet('alerts:dest:ntfy.sh:0123456789ab', {} as any);
ok(legacyDest.failingRecorded === false && legacyDest.rules === undefined && legacyDest.failingSince, 'that destination’s state is kept, but it will say so again, privately, if it still fails', legacyDest);

// ───────────────────────── Matching ─────────────────────────
console.log('\nAlerts');
const rule = (id: string, config: any) => ({ id, userId: 'u1', name: id, config, enabled: true, createdAt: '', updatedAt: '' });
ok(AL.matches(rule('r1', { entities: ['country:IND'] }), change({})), 'a change about a watched entity matches');
ok(!AL.matches(rule('r2', { entities: ['country:IND'] }), change({ importance: 4 })), 'below the rule’s minimum importance (default 5): no alert');
ok(!AL.matches(rule('r3', { entities: ['country:IND'], kinds: ['sanctions'] }), change({})), 'kind filter');
ok(AL.matches(rule('r4', { entities: ['company:x'], pricePct: 4 }), change({ kind: 'market', entityIds: ['company:x'], magnitude: 5 })) && !AL.matches(rule('r5', { entities: ['company:x'], pricePct: 4 }), change({ kind: 'market', entityIds: ['company:x'], magnitude: 3 })),
  'market moves: one alert at the bucket matching the rule’s threshold (4% → the 5% move)');
ok(AL.bucketFor('yield', 12) === 15 && AL.bucketFor('market', 50) === 20, 'thresholds map to producer buckets');
const e1 = CH.emitNew('check-producer', [change({ key: 'a', kind: 'news' })]); const e2 = CH.emitNew('check-producer', [change({ key: 'a', kind: 'news' }), change({ key: 'b', kind: 'news' })]);
ok(e1.baseline && e2.recorded === 1, 'a producer’s first run is a silent baseline; later runs record only new items', [e1, e2]);
ok(AL.checkWebhook('https://hooks.slack.com/services/x') === null && /https/.test(AL.checkWebhook('http://hooks.slack.com/x')) && /not allowed/.test(AL.checkWebhook('https://169.254.169.254/latest')), 'webhooks: https and allow-listed hosts only (no internal addresses)');

console.log('\nRules for “anything of these kinds”');
const S = AL._test.sanitizeConfig;
const shipOnly = S({ kinds: ['shipping'], minImportance: 6 });
ok(typeof shipOnly === 'object' && shipOnly.anyOfKinds === true && shipOnly.kinds.join() === 'shipping', 'kinds and nothing to watch: accepted as “anything of these kinds”, stored as such', shipOnly);
ok(typeof S({ minImportance: 5 }) === 'string' && typeof S({}) === 'string', 'neither kinds nor things to watch: still refused');
ok(typeof S({ entities: ['country:NOPE'], kinds: ['news'] }) === 'string', 'things to watch that are not known are refused, never read as “anything”');
ok(typeof S({ kinds: ['news'], anyOfKinds: false }) === 'string' && typeof S({ anyOfKinds: true }) === 'string', 'an explicit “specific things” with nothing picked, or “anything” with no kind, is refused');
ok(!AL.matches(rule('r6', { watchlists: ['gone'], kinds: ['shipping'] }), change({ kind: 'shipping', entityIds: [], importance: 8 })), 'a rule whose watchlist was deleted watches nothing, not everything (the choice is the stored flag)');
ok(AL.matches(rule('r7', { kinds: ['market'], anyOfKinds: true, pricePct: 5 }), change({ kind: 'market', entityIds: ['index:spx'], magnitude: 5 })) && !AL.matches(rule('r7', { kinds: ['market'], anyOfKinds: true, pricePct: 5 }), change({ kind: 'market', entityIds: ['index:spx'], magnitude: 2 })), 'market kinds keep their thresholds in a kinds-only rule');
ok(AL.allWatchedEntities().entities.size === 0 || ![...AL.allWatchedEntities().entities].some((x: string) => x.startsWith('index:')), 'a kinds-only rule adds nothing to what the market watch quotes');

// A user with a kinds-only shipping rule; an entity-less shipping change is recorded (no page request).
addUser('u1');
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'ship', 'u1', 'Shipping', JSON.stringify(shipOnly), iso(clock), iso(clock));
AL.invalidateRules();
CH.recordChange(change({ key: 'shipping:fall:hormuz:2026-11-30:30', kind: 'shipping', entityIds: [], grp: 'shipping:fall:hormuz:2026-11-30', magnitude: 30, title: 'Strait of Hormuz: 30% fewer ships', sourceId: 'imf-portwatch', importance: 6 }));
ok(DB.all("SELECT * FROM alert_events WHERE rule_id = 'ship'").length === 1, 'an entity-less shipping change gives the kinds-only rule one alert');
CH.recordChange(change({ key: 'shipping:fall:hormuz:2026-11-30:50', kind: 'shipping', entityIds: [], grp: 'shipping:fall:hormuz:2026-11-30', magnitude: 50, title: 'Strait of Hormuz: 50% fewer ships', sourceId: 'imf-portwatch', importance: 7 }));
ok(DB.all("SELECT * FROM alert_events WHERE rule_id = 'ship'").length === 2, 'the fall deepening to half (same group) still alerts again, as before');

console.log('\nGroups alert again except news stories');
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'haz', 'u1', 'Hazards', JSON.stringify({ entities: ['country:PHL'], minImportance: 5 }), iso(clock), iso(clock));
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'mk2', 'u1', 'Moves 2%', JSON.stringify({ entities: ['company:x'], pricePct: 2 }), iso(clock), iso(clock));
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'mk5', 'u1', 'Moves 5%', JSON.stringify({ entities: ['company:x'], pricePct: 5 }), iso(clock), iso(clock));
AL.invalidateRules();
CH.recordChange(change({ key: 'hazard:TC1:Orange', kind: 'hazard', entityIds: ['country:PHL'], grp: 'hazard:TC1', magnitude: 2, title: 'Orange', importance: 6 }));
CH.recordChange(change({ key: 'hazard:TC1:Red', kind: 'hazard', entityIds: ['country:PHL'], grp: 'hazard:TC1', magnitude: 3, title: 'Red', importance: 8 }));
ok(DB.all("SELECT * FROM alert_matches WHERE rule_id = 'haz'").length === 2, 'a hazard upgraded from Orange to Red alerts twice, as before');
CH.recordChange(change({ key: 'mkt:x:2026-12-01:down:2', kind: 'market', entityIds: ['company:x'], grp: 'mkt:x:2026-12-01:down', magnitude: 2, title: 'x −2%', importance: 5 }));
CH.recordChange(change({ key: 'mkt:x:2026-12-01:down:5', kind: 'market', entityIds: ['company:x'], grp: 'mkt:x:2026-12-01:down', magnitude: 5, title: 'x −5%', importance: 6 }));
ok(DB.all("SELECT * FROM alert_matches WHERE rule_id = 'mk2'").length === 1 && DB.all("SELECT * FROM alert_matches WHERE rule_id = 'mk5'").length === 1, 'two market rules at 2% and 5% each hear their own move, as before');
if (!CH.CHANGE_KINDS.coup) CH.registerChangeKind('coup', 'Coup attempts', '🪖');
CH.recordChange(change({ key: 'coup:438:2026-11-20:attempted', kind: 'coup', entityIds: ['country:PHL'], grp: 'coup:438:2026-11-20', title: 'Coup attempt reported', importance: 8 }));
CH.recordChange(change({ key: 'coup:438:2026-11-20:successful', kind: 'coup', entityIds: ['country:PHL'], grp: 'coup:438:2026-11-20', title: 'Coup attempt: the record now says it succeeded', importance: 9 }));
ok(DB.all("SELECT * FROM alert_matches WHERE rule_id = 'haz' AND change_key LIKE 'coup:438:%'").length === 2, 'a coup record’s new version (same group) alerts again, as before');
// A story recorded at two outlets (importance 5), then at four (7), in one group.
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'n5', 'u1', 'News 5', JSON.stringify({ kinds: ['news'], anyOfKinds: true, minImportance: 5 }), iso(clock), iso(clock));
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'n7', 'u1', 'News 7', JSON.stringify({ kinds: ['news'], anyOfKinds: true, minImportance: 7 }), iso(clock), iso(clock));
AL.invalidateRules();
CH.recordChange(change({ key: 'news:aaaa:2', kind: 'news', grp: 'news:aaaa', magnitude: 2, entityIds: ['country:FRA'], title: 'Story', importance: 5 }));
CH.recordChange(change({ key: 'news:aaaa:3', kind: 'news', grp: 'news:aaaa', magnitude: 3, entityIds: ['country:FRA'], title: 'Story', importance: 6 }));
CH.recordChange(change({ key: 'news:aaaa:4+', kind: 'news', grp: 'news:aaaa', magnitude: 4, entityIds: ['country:FRA'], title: 'Story', importance: 7 }));
const n5 = DB.all("SELECT change_key FROM alert_matches WHERE rule_id = 'n5'").map((r: any) => r.change_key), n7 = DB.all("SELECT change_key FROM alert_matches WHERE rule_id = 'n7'").map((r: any) => r.change_key);
ok(n5.join() === 'news:aaaa:2' && n7.join() === 'news:aaaa:4+', 'a growing story alerts each rule once: the importance-5 rule at two outlets, the importance-7 rule at four', { n5, n7 });

console.log('\nEntities found later');
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'org', 'u1', 'Organisation', JSON.stringify({ entities: ['igo:test-org'], minImportance: 5 }), iso(clock), iso(clock));
AL.invalidateRules();
CH.recordChange(change({ key: 'news:bbbb:3', kind: 'news', grp: 'news:bbbb', magnitude: 3, entityIds: ['country:DEU'], title: 'Story about a new organisation', importance: 6 }));
ok(!DB.get("SELECT 1 AS x FROM alert_matches WHERE rule_id = 'org'"), 'before: the story names no entity the rule watches');
const added = CH.addEntities('news:bbbb:3', ['igo:test-org', 'country:DEU']);
ok(added.join() === 'igo:test-org' && CH.getChange('news:bbbb:3').entityIds.includes('igo:test-org'), 'addEntities attaches only what is new to the stored change', added);
CH.addEntities('news:bbbb:3', ['igo:test-org']);
ok(DB.all("SELECT * FROM alert_matches WHERE rule_id = 'org'").length === 1 && DB.all("SELECT * FROM alert_matches WHERE rule_id = 'n5' AND change_key = 'news:bbbb:3'").length === 1, 'the rule watching it hears it once; a rule that heard it already is not told again');
ok(CH.addEntities('no-such-change', ['igo:test-org']).length === 0, 'nothing is attached to a change that is not stored');
// Rules that did not hear the story for reasons other than its entities are not told about it later:
// one paused when it was recorded, one made after it, and one for "anything of these kinds".
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,0,?,?)', 'paused', 'u1', 'Any news, paused', JSON.stringify({ kinds: ['news'], anyOfKinds: true, minImportance: 5 }), iso(clock), iso(clock));
AL.invalidateRules();
CH.recordChange(change({ key: 'news:cccc:2', kind: 'news', grp: 'news:cccc', magnitude: 2, entityIds: ['country:AUT'], title: 'An Austrian story', importance: 5 }));
clock += MIN;
DB.run("UPDATE alert_rules SET enabled = 1 WHERE id = 'paused'");
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'later', 'u1', 'Austria, made later', JSON.stringify({ entities: ['country:AUT'], minImportance: 5 }), iso(clock), iso(clock));
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'laterOrg', 'u1', 'The organisation, made later', JSON.stringify({ entities: ['igo:test-org-2'], minImportance: 5 }), iso(clock), iso(clock));
AL.invalidateRules();
const n5Before = DB.all("SELECT * FROM alert_matches WHERE rule_id = 'n5'").length;
CH.addEntities('news:cccc:2', ['igo:test-org-2']);
ok(!DB.get("SELECT 1 AS x FROM alert_matches WHERE rule_id IN ('paused', 'later', 'laterOrg')") && DB.all("SELECT * FROM alert_matches WHERE rule_id = 'n5'").length === n5Before,
  'a story gaining an entity is not news to a rule paused when it was recorded, to rules made after it, or to a rule for any news that heard it already',
  DB.all("SELECT rule_id FROM alert_matches WHERE change_key = 'news:cccc:2'"));
DB.run("UPDATE alert_rules SET enabled = 0 WHERE id IN ('paused', 'later', 'laterOrg')"); AL.invalidateRules();

// ───────────────────────── Deliveries ─────────────────────────
console.log('\nntfy: published as JSON');
addUser('u2');
const named = 'Ukraine — big moves';
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'ua', 'u2', named, JSON.stringify({ entities: ['country:UKR'], minImportance: 5, webhook: { url: 'https://ntfy.sh/my-terminal-topic', format: 'ntfy' } }), iso(clock), iso(clock));
AL.invalidateRules();
let legacyRefused = false; try { new Headers({ Title: `GIT — ${named}` }); } catch { legacyRefused = true; }
ok(legacyRefused, 'the earlier way (an em dash in the Title header) is refused by fetch before anything is sent');
calls.length = 0; answer = () => new Response('{"id":"abc","event":"message"}', { status: 200, headers: { 'RateLimit-Policy': '"messages";q=250;w=86400', RateLimit: '"messages";r=249;t=3600' } });
CH.recordChange(change({ key: 'conflict:ua:1', kind: 'conflict', entityIds: ['country:UKR'], title: 'Kharkiv: shelling intensifies', url: 'https://example.org/story', importance: 7 }));
await AL.flushOutbox();
const ntfyCall = calls.filter((c) => c.url.startsWith('https://ntfy.sh'));
const sentBody = ntfyCall[0] ? JSON.parse(ntfyCall[0].body) : {};
ok(ntfyCall.length === 1 && ntfyCall[0].url === 'https://ntfy.sh/' && ntfyCall[0].method === 'POST', 'one POST to the ntfy root, https://ntfy.sh/', ntfyCall.map((c) => c.url));
ok(sentBody.topic === 'my-terminal-topic' && sentBody.title === named && /Kharkiv/.test(sentBody.message), 'the JSON body carries the topic from the address, the dashed title and the alert', sentBody);
ok(ntfyCall[0] && Object.values(ntfyCall[0].headers).every((v) => [...v].every((ch) => ch.charCodeAt(0) <= 255)), 'no header carries a character outside Latin-1', ntfyCall[0]?.headers);
ok(sentBody.click === 'https://example.org/story' && !ntfyCall[0].body.includes('localhost'), 'with no public address, a tap opens the change’s own source, never localhost', sentBody.click);
ok(AL._test.loadDest(AL._test.destKey('https://ntfy.sh/my-terminal-topic')).quota === 250 && AL._test.loadDest(AL._test.destKey('https://ntfy.sh/my-terminal-topic')).remaining === 249, 'ntfy’s RateLimit headers are read: 250 a day, 249 left');
process.env.TERMINAL_PUBLIC_URL = 'https://terminal.example.org/';
ok(JSON.parse(AL.webhookRequest('ntfy', 'https://ntfy.sh/t', { items: [CH.getChange('conflict:ua:1')], more: 0 }, named).body).click === 'https://terminal.example.org/alerts', 'with TERMINAL_PUBLIC_URL a tap opens the inbox');
delete process.env.TERMINAL_PUBLIC_URL;
const selfHosted = AL.webhookRequest('ntfy', 'https://user:pa%C3%9F@push.example.org/ntfy/alerts?x=1', { items: [CH.getChange('conflict:ua:1')], more: 0 }, named);
ok(selfHosted.url === 'https://push.example.org/ntfy/?x=1' && JSON.parse(selfHosted.body).topic === 'alerts' && /^Basic /.test(selfHosted.headers.Authorization), 'a self-hosted ntfy under a path: its root, the topic in the body, credentials as a Basic header', selfHosted);
// ntfy sends a message over 4,096 bytes as a file attachment instead of text (docs.ntfy.sh/publish).
const longOnes = Array.from({ length: 10 }, (_, i) => ({ ...CH.getChange('conflict:ua:1'), key: `long:${i}`, title: `Long headline ${i} ${'é'.repeat(390)}`, url: `https://news.google.com/rss/articles/${'x'.repeat(240)}?oc=5` }));
const big = JSON.parse(AL.webhookRequest('ntfy', 'https://ntfy.sh/t', { items: longOnes, more: 15 }, named).body);
ok(Buffer.byteLength(big.message) <= 4096 && longOnes.every((_c, i) => big.message.includes(`Long headline ${i}`)) && /\+15 more in the inbox/.test(big.message), 'ten long alerts fit one ntfy message under 4,096 bytes (a larger one arrives as a file): every headline is there, shortened if need be', Buffer.byteLength(big.message));
ok(JSON.parse(AL.webhookRequest('ntfy', 'https://ntfy.sh/t', { items: [CH.getChange('conflict:ua:1')], more: 0 }, named).body).message.includes('https://example.org/story'), 'a message that fits keeps each alert’s link');

console.log('\nSlack: what the terminal did not write is escaped; its own links stay links');
{
  // Slack reads "<…>" as a control ("<!channel>" notifies the whole channel, "<@U…>" a person,
  // "<https://…|…>" is a link) and "&" as the start of an entity: only &, < and > are escaped
  // (api.slack.com/reference/surfaces/formatting). Three made-up headlines and a made-up rule name.
  const ruleName = 'Made up <!here> & co';
  const t0 = clock;
  const items = [
    change({ key: 'slack:1', kind: 'news', entityIds: ['country:ISL'], title: 'Made up: Q&A <!channel> <@U012AB3CD> 3 < 4 > 2 | pipe', url: 'https://example.org/a?b=1&c=<2>|3', importance: 6, at: iso(t0 + 1000) }),
    change({ key: 'slack:2', kind: 'news', entityIds: ['country:ISL'], title: 'Made up: <!everyone> wins & loses', url: 'https://example.org/b?x=1&y=2 z', importance: 6, at: iso(t0 + 2000) }),
    change({ key: 'slack:3', kind: 'news', entityIds: ['country:ISL'], title: 'Made up: <https://evil.example|click me>', importance: 6, at: iso(t0 + 3000) }),
  ];
  const SLACK = '{"text":"Made up &lt;!here&gt; &amp; co (3 alerts) · Global Intelligence Terminal\n📰 [6/10] Made up: Q&amp;A &lt;!channel&gt; &lt;@U012AB3CD&gt; 3 &lt; 4 &gt; 2 | pipe <https://example.org/a?b=1&amp;c=%3C2%3E%7C3|link>\n📰 [6/10] <https://example.org/b?x=1&amp;y=2%20z|Made up: &lt;!everyone&gt; wins &amp; loses>\n📰 [6/10] Made up: &lt;https://evil.example|click me&gt;"}'.replace(/\n/g, '\\n');
  const slackBody = (more: number) => { const b = AL.webhookRequest('slack', 'https://hooks.slack.com/services/made-up/escape', { items, more }, ruleName).body; slackTexts.push(String(JSON.parse(b).text)); return b; };
  const plain = slackBody(0);
  ok(plain === SLACK, 'the exact Slack body: the rule’s name and every title escaped, so no "<!channel>", "<!here>", "<!everyone>", "<@U…>" or link from a title works; each alert’s own link as <url|title> (a title with "|" stays text, then <url|link>), the address with &, |, <, > and spaces encoded', plain);
  process.env.TERMINAL_PUBLIC_URL = 'https://terminal.example.org';
  const more2: string = JSON.parse(slackBody(2)).text, more0: string = JSON.parse(slackBody(0)).text;
  delete process.env.TERMINAL_PUBLIC_URL;
  ok(more2.endsWith('\n+2 more in the inbox: <https://terminal.example.org/alerts|open the inbox>') && more0.endsWith('\n<https://terminal.example.org/alerts|Open the inbox>'),
    'with a public address the inbox is a link too: "+2 more in the inbox: <…/alerts|open the inbox>", or "<…/alerts|Open the inbox>"', [more2.split('\n').at(-1), more0.split('\n').at(-1)]);
  addUser('u9');
  DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'slackEsc', 'u9', ruleName, JSON.stringify({ entities: ['country:ISL'], minImportance: 1, webhook: { url: 'https://hooks.slack.com/services/made-up/escape', format: 'slack' } }), iso(clock), iso(clock));
  AL.invalidateRules();
  calls.length = 0; answer = () => new Response('ok', { status: 200 });
  for (const c of items) { CH.recordChange(c); clock += 1000; } // one second apart: the outbox keeps their order
  await AL.flushOutbox();
  const posted = calls.filter((c) => c.url === 'https://hooks.slack.com/services/made-up/escape');
  ok(posted.length === 1 && posted[0].body === SLACK, 'through the outbox, a Slack rule with that name hearing the three changes posts exactly that body', posted.map((c) => c.body));
  const d = JSON.parse(AL.webhookRequest('discord', 'https://discord.com/api/webhooks/0/made-up-escape', { items, more: 0 }, ruleName).body);
  ok(d.content === `${ruleName} (3 alerts) · Global Intelligence Terminal\n📰 [6/10] ${items[0].title} — ${items[0].url}\n📰 [6/10] ${items[1].title} — ${items[1].url}\n📰 [6/10] ${items[2].title}` && JSON.stringify(d.allowed_mentions) === '{"parse":[]}',
    'Discord: the same message as written, unescaped, with allowed_mentions that ping no one', d);
  DB.run("UPDATE alert_rules SET enabled = 0 WHERE id = 'slackEsc'"); AL.invalidateRules();
  // A brief's stored message (made up): its head, a group's name, a line's source, the notes and the
  // sources at its foot are escaped as its lines are; the line's own link stays a link.
  const bc = change({ key: 'today:u9:2027-01-02', kind: 'brief', owner: 'u9', entityIds: [], title: 'Daily brief, Sat 2 Jan: 1 line', sourceId: 'terminal-brief', quality: 'live', importance: 5, url: '/today?brief=2027-01-02' });
  AL.queueDigest(bc, {
    title: 'Daily brief, Sat 2 Jan: 1 line', head: ['Made up: head <!here> & co', 'Made up: late <@U012AB3CD> & co'],
    sections: [{ title: 'The world', lines: [{ text: 'Made up: a line', source: 'Made up <!channel> & sons', sourceId: 'made-up-src', at: iso(clock), when: '12:00', url: 'https://example.org/made-up/line', group: 'Made up <b> & co' }], more: 0 }],
    notes: ['Made up: a note <!everyone> & more'], sources: [{ id: 'made-up-src', name: 'Made up <!channel> & sons', publisher: 'Made up & co' }], open: '/today?brief=2027-01-02',
  });
  const briefSlack = AL.webhookRequest('slack', 'https://hooks.slack.com/services/made-up/brief-escape', { items: [CH.getChange(bc.key)], more: 0 }, 'Daily brief').body;
  slackTexts.push(String(JSON.parse(briefSlack).text));
  ok(briefSlack === JSON.stringify({ text: ['Daily brief, Sat 2 Jan: 1 line · Global Intelligence Terminal', 'Made up: head &lt;!here&gt; &amp; co', 'Made up: late &lt;@U012AB3CD&gt; &amp; co',
    '', 'The world', 'Made up &lt;b&gt; &amp; co:', '• <https://example.org/made-up/line|Made up: a line> — Made up &lt;!channel&gt; &amp; sons, 12:00',
    '', 'Made up: a note &lt;!everyone&gt; &amp; more', '', 'Sources: Made up &lt;!channel&gt; &amp; sons (Made up &amp; co)'].join('\n') }),
    'a brief to Slack: its head, group names, sources, notes and the foot’s list of sources escaped too; the line’s link as <url|text>', briefSlack);
}

console.log('\nSlack: a change in who fights a war (made-up title with &, <, > and curly quotes)');
{
  // War names and their sides (sidesSummary) bring "&" and “ ” into a conflict change's title, and a war's
  // link is its revision permalink (…?title=…&oldid=…). Through the ordinary outbox, a Slack rule gets each
  // &, < and > escaped exactly once, the curly quotes as they are, and the permalink as the line's link.
  addUser('u-war');
  const warUrl = 'https://en.wikipedia.org/w/index.php?title=Made_up_war_%26_front_(check)&oldid=700123';
  const war = change({ key: 'war:p9001:joined:country:NER:700123', kind: 'conflict', entityIds: ['event:conflict-made-up-war-check', 'country:NER', 'country:TCD'], sourceId: 'wikipedia-war-sides', quality: 'curated', importance: 7,
    title: 'Made up war & front (check): Niger now listed as fighting alongside Chad, against “Front <A> & <B>” > 2 groups', url: warUrl, at: iso(clock) });
  DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'slackWar', 'u-war', 'Wars & “sides”', JSON.stringify({ kinds: ['conflict'], anyOfKinds: true, minImportance: 5, webhook: { url: 'https://hooks.slack.com/services/made-up/war', format: 'slack' } }), iso(clock), iso(clock));
  AL.invalidateRules();
  calls.length = 0; answer = () => new Response('ok', { status: 200 });
  CH.recordChange(war); clock += 1000;
  await AL.flushOutbox();
  const posted = calls.filter((c) => c.url === 'https://hooks.slack.com/services/made-up/war');
  const text: string = posted.length === 1 ? JSON.parse(posted[0].body).text : '';
  const line = `${CH.CHANGE_KINDS.conflict.icon} [7/10] <https://en.wikipedia.org/w/index.php?title=Made_up_war_%26_front_(check)&amp;oldid=700123|Made up war &amp; front (check): Niger now listed as fighting alongside Chad, against “Front &lt;A&gt; &amp; &lt;B&gt;” &gt; 2 groups>`;
  ok(posted.length === 1 && text.split('\n').includes(line) && text.startsWith('Wars &amp; “sides”') && !/&amp;(amp|lt|gt);/.test(text),
    'a war change reaches a Slack rule through the outbox: its title’s &, < and > escaped exactly once (no “&amp;amp;”), the curly quotes kept, the rule’s name escaped, and the revision permalink as the line’s link', { bodies: posted.map((c) => c.body) });
  DB.run("UPDATE alert_rules SET enabled = 0 WHERE id = 'slackWar'"); AL.invalidateRules();
}

console.log('\nA brief’s time-off lines survive the fitting to Discord and ntfy');
{
  // A made-up busy late brief with two times off at the top of Data warnings. Fitting drops the last line of
  // the section with the most lines, the last section on a tie, and keeps each section's first line: with
  // `keep: 2` (what TODAY stores when there are several times off) it keeps both.
  const words = (s: string, n: number) => `Made up: ${s} ${'word '.repeat(n)}`.trim();
  const bl = (text: string, i: number, group?: string) => ({ text, source: 'Made up source', sourceId: 'made-up', at: iso(clock), when: '06:00', url: `https://example.org/made-up/${i}/${'p'.repeat(60)}`, ...(group ? { group } : {}) });
  const gapNew = 'The computer was asleep from 26 Mar 23:00 to 23:30 UTC', gapOld = 'The computer was asleep from 26 Mar 20:00 to 21:00 UTC';
  const busy = (keep?: number) => ({
    title: 'Daily brief, Sun 3 Jan: 16 lines', head: ['Times in UTC. Changes since Sat 2 Jan 07:00.', `Sent late: due Sun 3 Jan 07:00, sent 07:20. ${words('the terminal was not running, then waited', 20)}`],
    sections: [
      { title: 'Due today and tomorrow', lines: [0, 1, 2].map((i) => bl(words(`due ${i}`, 25), i, 'Today')), more: 0 },
      { title: 'On your lists', lines: [3, 4, 5].map((i) => bl(words(`listed ${i}`, 25), i, 'France')), more: 0 },
      { title: 'The world', lines: [6, 7, 8].map((i) => bl(words(`world ${i}`, 25), i, 'Corroborated news')), more: 2 },
      { title: 'Markets', lines: [bl(words('market 9', 10), 9)], more: 0 },
      { title: 'Data warnings', lines: [{ ...bl(gapNew, 10), url: '/data' }, { ...bl(gapOld, 11), url: '/data' }, ...[12, 13, 14, 15].map((i) => bl(words(`feed ${i}: failed`, 30), i))], more: 1, ...(keep ? { keep } : {}) },
    ],
    notes: [], sources: [{ id: 'made-up', name: 'Made up source' }], open: '/today?brief=2027-01-03',
  });
  const send = (key: string, fmt: string, url: string) => JSON.parse(AL.webhookRequest(fmt, url, { items: [CH.getChange(key)], more: 0 }, 'Daily brief').body);
  const dataPart = (t: string) => { const ls = t.split('\n'); const i = ls.indexOf('Data warnings'); return i < 0 ? [] : ls.slice(i + 1, ls.indexOf('', i) < 0 ? undefined : ls.indexOf('', i)); };
  for (const [key, keep] of [['today:u9:2027-01-03', 2], ['today:u9:2027-01-04', undefined]] as const) {
    AL.queueDigest(change({ key, kind: 'brief', owner: 'u9', entityIds: [], title: 'Daily brief', sourceId: 'terminal-brief', quality: 'live', importance: 5, url: '/today?brief=2027-01-03' }), busy(keep));
  }
  const plainD: string = send('today:u9:2027-01-04', 'discord', 'https://discord.com/api/webhooks/0/made-up-keep').content;
  ok(plainD.length <= 1900 && dataPart(plainD)[0]?.startsWith(`• ${gapNew} — `) && !plainD.includes(gapOld) && dataPart(plainD).includes('+6 more'),
    'the setting: without keep, Discord’s 1,900 characters leave Data warnings its first line only (the newest time off), the older one in "+6 more"', dataPart(plainD).map((l) => l.slice(0, 60)));
  const d: string = send('today:u9:2027-01-03', 'discord', 'https://discord.com/api/webhooks/0/made-up-keep').content;
  const n: string = send('today:u9:2027-01-03', 'ntfy', 'https://ntfy.sh/made-up-keep').message;
  ok(d.length <= 1900 && dataPart(d)[0]?.startsWith(`• ${gapNew} — `) && dataPart(d)[1]?.startsWith(`• ${gapOld} — `) && dataPart(d).includes('+5 more'),
    'Discord, keep 2: both times off first under Data warnings, the newest first; the failing sources in "+5 more"', dataPart(d).map((l) => l.slice(0, 60)));
  ok(Buffer.byteLength(n) <= 4000 && dataPart(n)[0]?.startsWith(`• ${gapNew} — `) && dataPart(n)[1]?.startsWith(`• ${gapOld} — `), 'ntfy, keep 2: both times off first too', dataPart(n).map((l) => l.slice(0, 60)));
  const j = send('today:u9:2027-01-03', 'json', 'https://example.org/made-up-hook/keep');
  ok(j.brief.sections.every((s: any) => !('keep' in s)) && j.brief.sections[4].lines.length === 6 && j.brief.sections[4].more === 1, 'JSON: every line as stored, and no keep (it is the fitting’s own)', j.brief.sections[4]);
}

console.log('\nRetries until the destination accepts');
const row = (key: string) => DB.get('SELECT * FROM alert_outbox WHERE change_key = ?', key);
let seq: Response[] = [];
answer = () => seq.shift() || new Response('ok', { status: 200 });
seq = [new Response('Service Unavailable', { status: 503, statusText: 'Service Unavailable' })];
CH.recordChange(change({ key: 'conflict:ua:2', kind: 'conflict', entityIds: ['country:UKR'], title: 'Second', importance: 7 }));
await AL.flushOutbox();
const r1 = row('conflict:ua:2');
ok(r1.sent_at === null && r1.attempts === 1 && Date.parse(r1.next_attempt_at) === clock + MIN && /^HTTP 503 Service Unavailable/.test(r1.last_error), 'a 503 leaves it pending: attempt 1, the next a minute later, the answer kept', r1);
clock += 30_000; calls.length = 0; await AL.flushOutbox();
ok(!calls.length && row('conflict:ua:2').sent_at === null, 'not tried again before its minute is up');
clock += 31_000; await AL.flushOutbox();
ok(row('conflict:ua:2').sent_at && row('conflict:ua:2').attempts === 2, 'the next run after the minute delivers it on a 200', row('conflict:ua:2'));
seq = [new Response('Too Many Requests', { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '120' } })];
CH.recordChange(change({ key: 'conflict:ua:3', kind: 'conflict', entityIds: ['country:UKR'], title: 'Third', importance: 7 }));
const t429 = clock; await AL.flushOutbox();
ok(Date.parse(row('conflict:ua:3').next_attempt_at) >= t429 + 120_000, 'a 429 with Retry-After 120 waits at least 120 seconds', row('conflict:ua:3').next_attempt_at);
CH.recordChange(change({ key: 'conflict:ua:4', kind: 'conflict', entityIds: ['country:UKR'], title: 'Fourth', importance: 7 }));
clock += 61_000; calls.length = 0; await AL.flushOutbox();
ok(!calls.length && Date.parse(row('conflict:ua:4').next_attempt_at) >= t429 + 120_000, 'nothing goes to that destination before then, a new alert included');
clock = t429 + 121_000; await AL.flushOutbox();
ok(row('conflict:ua:3').sent_at && row('conflict:ua:4').sent_at, 'after the wait both are delivered');

console.log('\nA destination that asks to wait for hours');
// ntfy.sh's daily quota: 429 with Retry-After until the visitor's day is over (22406 s seen live on 1 Dec 2026).
addUser('u6');
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'quota', 'u6', 'Quota', JSON.stringify({ entities: ['country:BRA'], minImportance: 5, webhook: { url: 'https://ntfy.sh/u6-topic', format: 'ntfy' } }), iso(clock), iso(clock));
AL.invalidateRules();
answer = () => new Response('{"code":42908,"http":429,"error":"limit reached: daily message quota reached"}', { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '22406', RateLimit: '"requests";r=59;t=5, "messages";r=0;t=22406', 'RateLimit-Policy': '"requests";q=60;w=300, "messages";q=250;w=86400' } });
CH.recordChange(change({ key: 'conflict:bra:1', kind: 'conflict', entityIds: ['country:BRA'], title: 'Brazil', importance: 7 }));
const tq = clock; await AL.flushOutbox();
ok(Date.parse(row('conflict:bra:1').next_attempt_at) === tq + 22406_000 && AL._test.loadDest(AL._test.destKey('https://ntfy.sh/u6-topic')).remaining === 0, 'the wait asked for (6 hours 13 minutes) is kept, and the day’s count read from the two RateLimit headers: none left', row('conflict:bra:1').next_attempt_at);
clock += 61 * MIN; calls.length = 0; await AL.flushOutbox();
const quotaChange = DB.all("SELECT * FROM change_feed WHERE key LIKE 'source:delivery-failing:ntfy.sh:%' AND title LIKE '%daily message quota reached%'");
ok(!calls.length && quotaChange.length === 1, 'an hour later, nothing was tried, and the change saying deliveries fail is recorded all the same', quotaChange.map((c: any) => c.title));
const qd = AL.deliveriesFor('u6').find((d: any) => d.ruleId === 'quota');
ok(qd.waitUntil && Date.parse(qd.waitUntil) === tq + 22406_000 && qd.lastError === 'HTTP 429 Too Many Requests: limit reached: daily message quota reached', 'the rule says when it is tried again and shows the destination’s answer in its own words', qd);
DB.run("UPDATE alert_rules SET enabled = 0 WHERE user_id = 'u6'"); DB.run("DELETE FROM alert_outbox WHERE user_id = 'u6'"); AL.invalidateRules();

console.log('\nTwo rules, one failing destination');
// A rule whose alert waits behind another rule's failed alert at the same destination shows that answer.
addUser('u7');
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'pA', 'u7', 'Argentina', JSON.stringify({ entities: ['country:ARG'], minImportance: 5, webhook: { url: 'https://ntfy.sh/u7-topic', format: 'ntfy' } }), iso(clock), iso(clock));
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'pB', 'u7', 'Conflicts', JSON.stringify({ kinds: ['conflict'], anyOfKinds: true, minImportance: 5, webhook: { url: 'https://ntfy.sh/u7-topic', format: 'ntfy' } }), iso(clock), iso(clock));
AL.invalidateRules();
answer = () => new Response('<html>Bad gateway</html>', { status: 502, statusText: 'Bad Gateway' });
CH.recordChange(change({ key: 'econ:arg:1', kind: 'econ', entityIds: ['country:ARG'], title: 'Argentina: inflation', importance: 6 }));
await AL.flushOutbox();
CH.recordChange(change({ key: 'conflict:chl:1', kind: 'conflict', entityIds: ['country:CHL'], title: 'Chile: clashes', importance: 6 }));
clock += 20_000; await AL.flushOutbox();
const pB = AL.deliveriesFor('u7').find((d: any) => d.ruleId === 'pB');
ok(pB.pending === 1 && pB.failingSince && pB.lastError === 'HTTP 502 Bad Gateway: Bad gateway', 'the rule whose alert waits behind the failing destination shows its answer too', pB);
// The destination works again: what waited goes on the next run, not at each alert's own retry time.
DB.run("UPDATE alert_outbox SET next_attempt_at = ? WHERE change_key = 'conflict:chl:1'", iso(clock + HOUR)); // an alert on its hourly retry
answer = () => new Response('ok', { status: 200 });
clock += MIN; await AL.flushOutbox();
const chl = () => DB.get("SELECT * FROM alert_outbox WHERE change_key = 'conflict:chl:1'");
ok(DB.get("SELECT sent_at FROM alert_outbox WHERE change_key = 'econ:arg:1'")?.sent_at && Date.parse(chl().next_attempt_at) <= clock, 'the first alert through: the destination works again, and the alert waiting for its hourly retry is due now', chl());
clock += MIN; await AL.flushOutbox();
ok(chl().sent_at, 'it is delivered on the next run, a minute later, not an hour later');
DB.run("UPDATE alert_rules SET enabled = 0 WHERE user_id = 'u7'"); DB.run("DELETE FROM alert_outbox WHERE user_id = 'u7'"); AL.invalidateRules();

console.log('\n24 hours of failures');
const failingAt = clock;
answer = () => new Response('<html>Bad gateway</html>', { status: 502, statusText: 'Bad Gateway' });
CH.recordChange(change({ key: 'conflict:ua:5', kind: 'conflict', entityIds: ['country:UKR'], title: 'Fifth', importance: 7 }));
const uaDest = AL._test.destKey('https://ntfy.sh/my-terminal-topic');
const sourceChanges = () => DB.all("SELECT key, importance, title FROM change_feed WHERE kind = 'source' AND key LIKE 'source:delivery-%' AND key LIKE ? ORDER BY created_at", `%:${uaDest}:%`);
let attempts = 0; let failingKeyAt = 0;
for (let i = 0; i < 80 && !row('conflict:ua:5').given_up_at; i++) {
  await AL.flushOutbox(); attempts++;
  if (!failingKeyAt && sourceChanges().length) failingKeyAt = clock;
  const next = row('conflict:ua:5').next_attempt_at; if (next) clock = Math.max(clock + 1000, Date.parse(next));
}
const given = row('conflict:ua:5');
ok(given.given_up_at && Date.parse(given.given_up_at) - failingAt >= DAY && given.sent_at === null && given.last_error === 'HTTP 502 Bad Gateway: Bad gateway', 'after 24 hours of failures it is given up, never marked sent, the answer kept (its markup removed)', given);
ok(given.attempts >= 20 && given.attempts <= 30, 'tried after 1, 5, 15 and 60 minutes, then hourly', given.attempts);
const sc = sourceChanges();
ok(sc.length === 1 && sc[0].importance === 6 && /ntfy\.sh have failed for an hour: HTTP 502 Bad Gateway/.test(sc[0].title) && failingKeyAt - failingAt >= HOUR && failingKeyAt - failingAt < 2 * HOUR, 'one “source” change (importance 6) once the destination has failed for an hour, with its answer', sc);
const dl = AL.deliveriesFor('u2').find((d: any) => d.ruleId === 'ua');
ok(dl.givenUp === 1 && dl.failingSince && /^HTTP 502/.test(dl.lastError) && dl.destination === 'ntfy.sh', 'the rule’s deliveries say it is failing, with the destination’s answer', dl);
answer = () => new Response('ok', { status: 200 });
CH.recordChange(change({ key: 'conflict:ua:6', kind: 'conflict', entityIds: ['country:UKR'], title: 'Sixth', importance: 7 }));
clock += HOUR; await AL.flushOutbox();
const back = sourceChanges();
ok(row('conflict:ua:6').sent_at && back.length === 2 && back[1].importance === 3 && /work again/.test(back[1].title), 'when it works again: delivered, and one change saying so', back);

console.log('\nTwo rules, one change: the inbox once, each destination once');
addUser('u5');
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'inboxOnly', 'u5', 'Mexico', JSON.stringify({ entities: ['country:MEX'], minImportance: 5 }), iso(clock), iso(clock));
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'phone', 'u5', 'Conflicts to my phone', JSON.stringify({ kinds: ['conflict'], anyOfKinds: true, minImportance: 7, webhook: { url: 'https://ntfy.sh/u5-phone', format: 'ntfy' } }), iso(clock), iso(clock));
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'phone2', 'u5', 'Mexico to my phone too', JSON.stringify({ entities: ['country:MEX'], minImportance: 5, webhook: { url: 'https://ntfy.sh/u5-phone', format: 'ntfy' } }), iso(clock), iso(clock));
AL.invalidateRules();
CH.recordChange(change({ key: 'conflict:mex:1', kind: 'conflict', entityIds: ['country:MEX'], title: 'Clashes in Sinaloa', importance: 8 }));
ok(DB.all("SELECT * FROM alert_events WHERE user_id = 'u5' AND change_key = 'conflict:mex:1'").length === 1 && DB.all("SELECT * FROM alert_outbox WHERE user_id = 'u5' AND change_key = 'conflict:mex:1'").length === 1,
  'a change matching an inbox-only rule first still reaches the phone rule’s destination, once even though two rules point there', DB.all("SELECT rule_id FROM alert_outbox WHERE user_id = 'u5'"));
CH.addEntities('conflict:mex:1', ['country:USA']);
ok(DB.all("SELECT * FROM alert_outbox WHERE user_id = 'u5' AND change_key = 'conflict:mex:1'").length === 1, 'offered again with a new entity: nothing is sent twice');
DB.run("UPDATE alert_rules SET enabled = 0 WHERE user_id = 'u5'"); DB.run("DELETE FROM alert_outbox WHERE user_id = 'u5'"); AL.invalidateRules();

console.log('\nEvery pending alert is delivered');
addUser('u3');
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'many', 'u3', 'Everything in Chile', JSON.stringify({ entities: ['country:CHL'], minImportance: 1, webhook: { url: 'https://hooks.slack.com/services/T0/B0/xyz', format: 'slack' } }), iso(clock), iso(clock));
AL.invalidateRules();
let n500 = 0; calls.length = 0;
answer = () => (++n500 === 2 ? new Response('internal', { status: 500, statusText: 'Internal Server Error' }) : new Response('ok', { status: 200 }));
for (let i = 0; i < 25; i++) CH.recordChange(change({ key: `cl:${i}`, kind: 'econ', entityIds: ['country:CHL'], title: `Chile item ${i}`, importance: 3 }));
await AL.flushOutbox();
const clRows = () => DB.all("SELECT * FROM alert_outbox WHERE rule_id = 'many' ORDER BY change_key");
ok(clRows().filter((r: any) => r.sent_at).length === 10 && clRows().every((r: any) => !r.sent_at || r.attempts >= 1) && calls.filter((c) => c.url.includes('slack')).length === 2, 'the second message fails: ten sent, the rest pending, none marked sent without a 2xx', clRows().map((r: any) => [r.change_key, !!r.sent_at]));
clock += MIN; calls.length = 0; await AL.flushOutbox();
const slackCalls = calls.filter((c) => c.url.includes('slack')).map((c) => JSON.parse(c.body).text);
ok(clRows().every((r: any) => r.sent_at) && slackCalls.length === 2, 'the next run delivers the other fifteen: all 25 arrive', clRows().filter((r: any) => !r.sent_at).length);
ok(/\+5 more in the inbox/.test(slackCalls[0]) && slackCalls[0].split('\n').filter((l: string) => /Chile item/.test(l)).length === 10 && slackCalls[1].split('\n').filter((l: string) => /Chile item/.test(l)).length === 5, 'ten to a message, with “+N more in the inbox”', slackCalls);

console.log('\nPast the daily budget: one digest');
const destKey = AL._test.destKey('https://hooks.slack.com/services/T0/B0/xyz');
const st = AL._test.loadDest(destKey); st.sent = Array.from({ length: 250 }, (_, i) => clock - DAY + 2 * HOUR + i * 1000); CH.kvSet(`alerts:dest:${destKey}`, st);
for (let i = 0; i < 25; i++) CH.recordChange(change({ key: `cl2:${i}`, kind: 'econ', entityIds: ['country:CHL'], title: `Chile later ${i}`, importance: 3 + (i % 5) }));
calls.length = 0; await AL.flushOutbox();
const held = DB.all("SELECT * FROM alert_outbox WHERE change_key LIKE 'cl2:%'");
ok(!calls.length && held.every((r: any) => !r.sent_at && Date.parse(r.next_attempt_at) === clock - DAY + 2 * HOUR + DAY), 'over budget: nothing is sent while the count is spent; everything waits for a free slot', held[0]);
const many = AL.deliveriesFor('u3').find((d: any) => d.ruleId === 'many');
ok(many?.digestAt && Date.parse(many.digestAt) === clock - DAY + 2 * HOUR + DAY && many.usedToday === 250 && many.pending === 25, 'the rule’s deliveries say the daily limit is reached and when the digest goes', many);
clock = clock - DAY + 2 * HOUR + DAY; calls.length = 0; await AL.flushOutbox();
const digest = calls.filter((c) => c.url.includes('slack')).map((c) => JSON.parse(c.body).text);
ok(digest.length === 1 && /25 alerts/.test(digest[0]) && /\+20 more in the inbox/.test(digest[0]) && DB.all("SELECT * FROM alert_outbox WHERE change_key LIKE 'cl2:%' AND sent_at IS NOT NULL").length === 25, 'when a slot frees, one digest carries all 25 (the five most important listed)', digest);

console.log('\nThe destination says how many messages are left');
// ntfy counts messages per visitor (the network's address, shared with anything else on it): when it
// answers that one message is left, the next one carries everything still waiting, as a digest.
addUser('u8');
DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', 'lastOne', 'u8', 'Everything in Peru', JSON.stringify({ entities: ['country:PER'], minImportance: 1, webhook: { url: 'https://ntfy.sh/u8-topic', format: 'ntfy' } }), iso(clock), iso(clock));
AL.invalidateRules();
calls.length = 0; answer = () => new Response('{"id":"x"}', { status: 200, headers: { 'RateLimit-Policy': '"messages";q=250;w=86400', RateLimit: '"messages";r=1;t=3600' } });
for (let i = 0; i < 25; i++) CH.recordChange(change({ key: `per:${i}`, kind: 'econ', entityIds: ['country:PER'], title: `Peru item ${i}`, importance: 3 }));
await AL.flushOutbox();
const perCalls = calls.filter((c) => c.url.startsWith('https://ntfy.sh')).map((c) => JSON.parse(c.body));
ok(perCalls.length === 2 && !/alerts since/.test(perCalls[0].message) && /^25 alerts|15 alerts since/.test(perCalls[1].message.split('\n')[0]) && DB.all("SELECT * FROM alert_outbox WHERE change_key LIKE 'per:%' AND sent_at IS NOT NULL").length === 25,
  'one message left after the first ten: the second message is a digest of the other fifteen, and all 25 count as delivered', perCalls.map((b: any) => b.message.split('\n')[0]));
DB.run("UPDATE alert_rules SET enabled = 0 WHERE user_id = 'u8'"); AL.invalidateRules();

console.log('\nTold by default');
addUser('u4');
const job = SC.jobStatus('alert-delivery');
ok(job && job.light && job.everyMs === 60_000, 'deliveries are a light job every minute');
// The scheduler runs the job on its own clock (kept in step with this one): no page, no request.
const tick = async (ms: number) => { clock = ms; await SC._test.tick(ms); await SC._test.idle(); };
SC._test.pin(clock); SC._test.only(['alert-delivery']); SC.startScheduler();
await tick(clock + 31_000);
const defaults = (u: string) => DB.all("SELECT * FROM alert_rules WHERE user_id = ? AND name = 'Data sources and deliveries'", u);
ok(defaults('u4').length === 1 && defaults('u0').length === 1 && JSON.parse(defaults('u4')[0].config).anyOfKinds === true, 'the first delivery run gives every user the rule “Data sources and deliveries” (no page request)', defaults('u4').map((r: any) => r.config));
await tick(clock + 2 * MIN);
ok(defaults('u4').length === 1, 'it is created once');
DB.run("DELETE FROM alert_rules WHERE user_id = 'u4' AND name = 'Data sources and deliveries'"); AL.invalidateRules();
await tick(clock + 4 * MIN);
ok(defaults('u4').length === 0, 'a deleted default rule stays deleted');
CH.recordChange({ key: 'source:overdue:test:1', kind: 'source', entityIds: [], sourceId: 'terminal-audit', quality: 'live', importance: 5, title: 'Data source stopped: Test', at: iso(clock) });
ok(DB.get("SELECT 1 AS x FROM alert_events WHERE user_id = 'u0' AND change_key = 'source:overdue:test:1'"), 'a “source” change of importance 5 lands in the inbox with no setup');
CH.recordChange({ key: 'audit:schedule-ending:all:abc', kind: 'data', entityIds: [], sourceId: 'terminal-audit', quality: 'estimate', importance: 5, title: 'The hand-entered BoJ schedule ends in 30 days', at: iso(clock) });
ok(DB.get("SELECT 1 AS x FROM alert_events WHERE user_id = 'u0' AND change_key = 'audit:schedule-ending:all:abc'"), 'an audit warning that a hand-kept schedule runs out lands there too');
const detail = SC.jobStatus('alert-delivery')?.detail || '';
ok(/pending|nothing waiting/.test(detail), 'the job’s line on the Data page says what waits', detail);

console.log('\nOne reader’s delivery notices stay theirs');
// Sign-in on, readers A, B and C. A's phone topic fails for an hour; C's rule uses the same topic. The
// notice names the reader's rules, so each gets their own and nobody else sees it: not B's inbox (B's
// default rule hears every source change of 5+), not B's rule for every source change at 1+, not B's
// deliveries, not the change feed signed out or signed in as B. Likewise the recovery.
for (const u of ['uA', 'uB', 'uC']) { addUser(u); AL.ensureDefaultRules(u); }
const addRule = (id: string, user: string, name: string, config: any) => DB.run('INSERT INTO alert_rules (id, user_id, name, config, enabled, created_at, updated_at) VALUES (?,?,?,?,1,?,?)', id, user, name, JSON.stringify(config), iso(clock), iso(clock));
addRule('a1', 'uA', 'My private Iran watch', { entities: ['country:IRN'], minImportance: 5, webhook: { url: 'https://ntfy.sh/a-private', format: 'ntfy' } });
addRule('c1', 'uC', 'C’s Iran desk', { entities: ['country:IRN'], minImportance: 5, webhook: { url: 'https://ntfy.sh/a-private', format: 'ntfy' } });
addRule('b1', 'uB', 'Every source change to my phone', { kinds: ['source'], anyOfKinds: true, minImportance: 1, webhook: { url: 'https://ntfy.sh/b-phone', format: 'ntfy' } });
AL.invalidateRules();
answer = (c) => (c.body.includes('"topic":"a-private"') ? new Response('<html>Bad gateway</html>', { status: 502, statusText: 'Bad Gateway' }) : new Response('{"id":"x"}', { status: 200 }));
const destA = AL._test.destKey('https://ntfy.sh/a-private');
const notices = (kind: string) => DB.all('SELECT key, owner, title, detail FROM change_feed WHERE key LIKE ? ORDER BY key', `source:delivery-${kind}:${destA}:%`) as any[];
const tA = clock;
CH.recordChange(change({ key: 'conflict:irn:1', kind: 'conflict', entityIds: ['country:IRN'], title: 'Strikes near Isfahan', importance: 7 }));
for (let i = 0; i < 30 && clock - tA < 2 * HOUR; i++) { await AL.flushOutbox(); clock += 5 * MIN; }
const failingN = notices('failing'); const forA = failingN.find((n) => n.owner === 'uA'), forC = failingN.find((n) => n.owner === 'uC');
ok(failingN.length === 2 && forA && forC, 'an hour of failures: one notice for each reader whose alerts wait there, each owned by its reader', failingN.map((n) => [n.key, n.owner]));
ok(forA && forC && /“My private Iran watch”/.test(forA.detail) && !/C’s Iran desk/.test(forA.detail) && /“C’s Iran desk”/.test(forC.detail) && !/My private Iran watch/.test(forC.detail), 'each names only its own reader’s rules', failingN.map((n) => n.detail));
const inboxOf = (u: string) => (DB.all("SELECT change_key FROM alert_events WHERE user_id = ? AND change_key LIKE 'source:delivery-%'", u) as any[]).map((r) => r.change_key);
ok(forA && inboxOf('uA').length === 1 && inboxOf('uA')[0] === forA.key, 'A’s inbox has A’s notice, with A’s rule name (A’s default rule heard it)', inboxOf('uA'));
ok(inboxOf('uB').length === 0, 'B’s inbox has nothing of it, though B’s default rule hears every source change of 5+', inboxOf('uB'));
const bHeard = () => DB.all("SELECT change_key FROM alert_matches WHERE rule_id = 'b1' AND change_key LIKE 'source:delivery-%'").length + DB.all("SELECT change_key FROM alert_outbox WHERE user_id = 'uB' AND change_key LIKE 'source:delivery-%'").length;
ok(bHeard() === 0, 'B’s rule for every source change does not hear it, and nothing of it goes to B’s phone', bHeard());
const bDel = JSON.stringify(AL.deliveriesFor('uB'));
ok(!bDel.includes('Iran') && !/"failingSince":"/.test(bDel), 'B’s deliveries show nothing of A’s destination', bDel);
const feed = (viewer?: string) => CH.recentChanges({ kinds: ['source'], limit: 100, viewer }).filter((c: any) => c.key.includes(destA)).map((c: any) => c.key);
ok(feed().length === 0 && feed('uB').length === 0 && forA && feed('uA').join() === forA.key, 'the change feed: nothing of it signed out or signed in as B; signed in as A, A’s own notice', { out: feed(), b: feed('uB'), a: feed('uA') });
ok(/api\.get\('\/changes', \(req: AuthedRequest, res\) => \{\n[^\n]*\n[^\n]*viewer: req\.userId/.test(fs.readFileSync('server/index.ts', 'utf8')), '/api/changes reads the feed as the signed-in reader (signed out: public changes only)');
ok(CH.countChanges(['country:IRN'], iso(tA - MIN), 1) >= 1 && !CH.getChange(forA?.key)?.entityIds.length, 'the notice carries no entity, so profiles and note badges never count it');
let appendErr = ''; try { AL.appendToNote('uB', forA?.key, { daily: 'B’s day' }); } catch (e: any) { appendErr = e.message; }
ok(/no longer stored/.test(appendErr), 'B cannot copy A’s notice into a note by its key', appendErr);
answer = () => new Response('{"id":"x"}', { status: 200 });
clock += HOUR; await AL.flushOutbox();
const backN = notices('back');
ok(backN.length === 2 && backN.some((n) => n.owner === 'uA' && /“My private Iran watch”/.test(n.detail)) && backN.some((n) => n.owner === 'uC'), 'when it works again, each reader told it failed is told it works, privately', backN.map((n) => [n.key, n.owner]));
ok(bHeard() === 0 && inboxOf('uB').length === 0 && !feed().some((k: string) => k.includes('delivery-back')) && !feed('uB').some((k: string) => k.includes('delivery-back')), 'B hears and sees nothing of the recovery either (B’s rule at 1+ would hear a public one)');
DB.run("UPDATE alert_rules SET enabled = 0 WHERE user_id IN ('uA', 'uB', 'uC')"); AL.invalidateRules();

console.log('\nHousekeeping');
CH.recordChange(change({ key: 'gone:1', kind: 'conflict', entityIds: ['country:UKR'], title: 'Will be pruned', importance: 7 }));
ok(DB.get("SELECT 1 AS x FROM alert_events WHERE change_key = 'gone:1'"), 'alerted');
DB.run("DELETE FROM change_feed WHERE key = 'gone:1'");
clock += 2 * DAY; const kept = AL._test.housekeeping();
ok(kept && kept.events >= 1 && !DB.get("SELECT 1 AS x FROM alert_events WHERE change_key = 'gone:1'") && !DB.get("SELECT 1 AS x FROM alert_matches WHERE change_key = 'gone:1'"), 'the daily housekeeping removes alerts whose change the feed no longer keeps', kept);
ok(AL._test.housekeeping() === null, 'once a day');

ok(!C.SOURCES.some((s: any) => s.id === undefined) && C.SOURCES.some((s: any) => s.id === 'terminal-audit'), 'delivery changes name a registered source (terminal-audit)');

// Every Slack text this suite produced (built or posted, the 25 alerts and the digest included): with each
// of the terminal's own links (<https://…|…>) taken out, no < or > is left, and every & begins &amp;, &lt; or &gt;.
const slackClean = (t: string) => !/[<>]/.test(t.replace(/<https?:\/\/[^\s|<>]+\|[^<>]+>/g, '')) && !/&(?!amp;|lt;|gt;)/.test(t);
ok(slackTexts.length >= 9 && slackTexts.every(slackClean), `Slack: every text this suite produced (${slackTexts.length}) escapes what the terminal did not write`, slackTexts.filter((t) => !slackClean(t)));

fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nAll alert checks passed');
process.exitCode = failures ? 1 : 0;
