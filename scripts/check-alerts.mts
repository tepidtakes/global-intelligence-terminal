// Offline checks for alerts: matching a change against a rule (entities, importance, kinds, market
// thresholds), producers' silent first run, and which webhook hosts are allowed.
// Run: npm run check:alerts
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';

process.env.TERMINAL_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'git-alerts-check-'));
// Nothing here may reach the network: a missing fixture must fail loudly.
globalThis.fetch = (async (u: any) => { throw new Error(`offline check: no network (${u})`); }) as typeof fetch;
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const fx = (dir: string, f: string) => fs.readFileSync(path.join('scripts/fixtures', dir, f), 'utf8');
const seed = (key: string, payload: unknown, fetchedAt = new Date().toISOString()) => {
  const dir = path.join(process.env.TERMINAL_DATA_DIR!, 'cache'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, crypto.createHash('sha1').update(key).digest('hex') + '.json'), JSON.stringify({ fetchedAt, payload }));
};

const CH = await imp('server/changes.ts');
const AL = await imp('server/alerts.ts');

let failures = 0;
const ok = (cond: unknown, label: string, detail?: unknown) => { console.log(`${cond ? '  ✓' : '  ✗'} ${label}${!cond && detail !== undefined ? ` — got ${JSON.stringify(detail)}` : ''}`); if (!cond) failures++; };
const near = (a: number | undefined | null, b: number, eps = 0.05) => a != null && Math.abs(a - b) < eps;

// ───────────────────────── Alerts ─────────────────────────
console.log('\nAlerts');
const rule = (id: string, config: any) => ({ id, userId: 'u1', name: id, config, enabled: true, createdAt: '', updatedAt: '' });
const change = (o: any) => ({ key: `k${Math.random()}`, kind: 'tariff', entityIds: ['country:IND'], title: 't', sourceId: 'census-trade', quality: 'official', importance: 7, at: new Date().toISOString(), ...o });
ok(AL.matches(rule('r1', { entities: ['country:IND'] }), change({})), 'a change about a watched entity matches');
ok(!AL.matches(rule('r2', { entities: ['country:IND'] }), change({ importance: 4 })), 'below the rule’s minimum importance (default 5): no alert');
ok(!AL.matches(rule('r3', { entities: ['country:IND'], kinds: ['sanctions'] }), change({})), 'kind filter');
ok(AL.matches(rule('r4', { entities: ['company:x'], pricePct: 4 }), change({ kind: 'market', entityIds: ['company:x'], magnitude: 5 })) && !AL.matches(rule('r5', { entities: ['company:x'], pricePct: 4 }), change({ kind: 'market', entityIds: ['company:x'], magnitude: 3 })),
  'market moves: one alert at the bucket matching the rule’s threshold (4% → the 5% move)');
ok(AL.bucketFor('yield', 12) === 15 && AL.bucketFor('market', 50) === 20, 'thresholds map to producer buckets');
const e1 = CH.emitNew('check-producer', [change({ key: 'a', kind: 'news' })]); const e2 = CH.emitNew('check-producer', [change({ key: 'a', kind: 'news' }), change({ key: 'b', kind: 'news' })]);
ok(e1.baseline && e2.recorded === 1, 'a producer’s first run is a silent baseline; later runs record only new items', [e1, e2]);
ok(AL.checkWebhook('https://hooks.slack.com/services/x') === null && /https/.test(AL.checkWebhook('http://hooks.slack.com/x')) && /not allowed/.test(AL.checkWebhook('https://169.254.169.254/latest')), 'webhooks: https and allow-listed hosts only (no internal addresses)');


fs.rmSync(process.env.TERMINAL_DATA_DIR!, { recursive: true, force: true });
console.log(failures ? `\n${failures} check(s) failed` : '\nAll alert checks passed');
process.exitCode = failures ? 1 : 0;
