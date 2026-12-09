// Reads the real sources and reports what could not be parsed or matched, so drift in a page or an
// API is caught early: the Wikipedia conflict list, the sides of the wars inside its major wars and
// the election calendars, the central banks' schedule pages, the agencies' release calendars and the
// calendar's result sources, Wikidata's meetings of the web's organizations, and the World Bank vs
// IMF cross-checks. Needs internet access. Run: npm run check:live
// (behind a proxy: NODE_USE_ENV_PROXY=1 npm run check:live)
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
process.env.TERMINAL_DATA_DIR ||= fs.mkdtempSync(path.join(os.tmpdir(), 'git-live-check-')); // never the real data folder
const imp = (p: string) => import(pathToFileURL(path.resolve(p)).href);
const { parseConflicts, parseElectionCalendar, INTENSITY, selection, findInfobox, infoboxTemplateName, parseWarInfo } = await imp('server/worldEvents.ts');
const { fetchJson } = await imp('server/cache.ts');

// Through the terminal's own network gate, so a host that cannot be reached gets a readable reason.
const wt = async (page: string) => (await fetchJson(`https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(page)}&prop=wikitext&format=json&formatversion=2&redirects=1`)).parse.wikitext as string;
let problems = 0;
/** One source at a time: a source that is down is reported and the rest still run. */
async function section(title: string, run: () => Promise<void>) {
  console.log(`\n${title}`);
  try { await run(); } catch (e: any) { problems++; console.log(`  ✗ ${e.message}`); }
}

let listed: any[] = []; // the conflict list as read above, for the war sides below
await section('Wikipedia: ongoing armed conflicts', async () => {
  const conflicts = listed = parseConflicts(await wt('List of ongoing armed conflicts'));
  console.log(`  Conflicts parsed: ${conflicts.length}`);
  for (const k of Object.keys(INTENSITY)) console.log(`    ${k}: ${conflicts.filter((c: any) => c.intensity === k).length}`);
  for (const c of conflicts.slice(0, 6)) console.log(`    • [${c.intensity}] ${c.name} — since ${c.start} — ${c.locations.map((l: any) => l.name).join(', ')} — ${c.yearly.map((y: any) => `${y.year}: ${y.deaths}`).join(', ')}`);
  const unresolved = [...new Set(conflicts.flatMap((c: any) => c.locations.filter((l: any) => !l.id).map((l: any) => l.name)))];
  console.log(`  Locations not matched to a country (${unresolved.length}): ${unresolved.join(', ') || '—'}`);
  if (conflicts.length < 30) { problems++; console.log('  ✗ suspiciously few conflicts'); }
  if (conflicts.some((c: any) => !c.locations.length)) { problems++; console.log('  ✗ conflicts without locations:', conflicts.filter((c: any) => !c.locations.length).map((c: any) => c.name)); }
});

// War sides: the app's own reader (server/wars.ts) over the wars inside the major wars, chosen as the app
// chooses them (selection()): the revision each article is at, then its opening section and the infobox
// there, or in the template the section names for it.
await section('Wikipedia: sides of the wars inside major wars', async () => {
  if (!listed.length) throw new Error('the conflict list was not read above, so there are no wars to read');
  const majors = listed.filter((c: any) => c.intensity === 'major-war');
  const { latestRevisions } = await imp('server/elections.ts');
  const { readLeads } = await imp('server/wars.ts');
  const links = [...selection(majors).keys()] as string[];
  const revs: Map<string, any> = await latestRevisions(links);
  const noArticle = links.filter((t) => revs.get(t)?.missing);
  const { leads, failed, stop } = await readLeads(links.filter((t) => !revs.get(t)?.missing));
  const read = [...leads].filter(([, l]) => l) as [string, any][];
  const viaTemplate = new Map<string, string>();
  for (const [t, l] of read) if (!findInfobox(l.text)) { const tpl = infoboxTemplateName(l.text); if (tpl) viaTemplate.set(t, `Template:${tpl}`); }
  // The templates are read last, as the job reads them; a refusal there is a refusal of the reading too.
  const tplRead = viaTemplate.size && !stop ? await readLeads([...new Set(viaTemplate.values())]) : undefined;
  const tpls: Map<string, any> = tplRead?.leads ?? new Map();
  const refused = stop || tplRead?.stop;
  const wars: { lead: any; template?: any; info: any }[] = []; const noBox: string[] = []; const tplNotRead: string[] = [];
  for (const [t, l] of read) {
    // A template that was not read (refused) says nothing about where Wikipedia keeps its infoboxes.
    if (viaTemplate.has(t) && tpls.get(viaTemplate.get(t)!) === undefined) { tplNotRead.push(t); continue; }
    const template = viaTemplate.has(t) ? tpls.get(viaTemplate.get(t)!) || undefined : undefined;
    const box = findInfobox(l.text) || (template ? findInfobox(template.text) : undefined);
    if (box) wars.push({ lead: l, template, info: parseWarInfo(l.title, box) }); else noBox.push(t);
  }
  const withSides = wars.filter((w) => w.info.ongoing && w.info.sides.length >= 2).map((w) => w.info);
  console.log(`  ${links.length} articles inside major wars${noArticle.length ? ` (${noArticle.length} without an article)` : ''} → ${read.length} opening sections read, ${wars.length} infoboxes (${[...viaTemplate.keys()].filter((t) => tpls.get(viaTemplate.get(t)!)).length} in a template of their own), ${withSides.length} ongoing with ≥2 sides${failed.size ? `, ${failed.size} not read (${[...new Set(failed.values())][0]})` : ''}`);
  const differ = read.filter(([t, l]) => revs.get(t)?.revid !== l.revid).length;
  if (differ) console.log(`  ${differ} articles were edited between the revision check and the download (their newer revision was read)`);
  const lead = (s: any) => s.participants.filter((p: any) => p.role === 'main' && !p.former && p.depth === 1).slice(0, 3).map((p: any) => p.name).join(', ') || s.participants[0]?.name || '—';
  for (const w of wars) console.log(`    • ${w.info.name} — revision ${w.lead.revid} of ${w.lead.revisedAt}${w.template ? `, infobox in “${w.template.title}” (revision ${w.template.revid} of ${w.template.revisedAt})` : ''}${w.info.ongoing ? '' : ', not ongoing'}: ${w.info.sides.map((s: any) => `${s.index}. ${lead(s)}`).join('  vs  ') || 'no sides'}`);
  const unstamped = read.filter(([, l]) => !(l.revid > 0) || !Number.isFinite(Date.parse(l.revisedAt))).map(([t]) => t);
  if (unstamped.length) { problems++; console.log(`  ✗ articles read without a revision id and time: ${unstamped.join(' | ')}`); }
  console.log(`  Opening sections with no Infobox military conflict (${noBox.length}): ${noBox.join(' | ') || '—'}`);
  if (noBox.length * 3 > read.length - tplNotRead.length) { problems++; console.log('  ✗ more than a third of the opening sections read have no conflict infobox: Wikipedia moved its infoboxes, and the reader must change'); }
  const junk = withSides.flatMap((w: any) => w.sides.flatMap((s: any) => s.participants)).filter((p: any) => /\{\{|\}\}|\[\[|^\W+$|^(military|diplomatic)? ?support$/i.test(p.name));
  if (junk.length) { problems++; console.log(`  ✗ unparsed participant names: ${junk.slice(0, 5).map((p: any) => p.name).join(' | ')}`); }
  if (withSides.length < 5) { problems++; console.log('  ✗ suspiciously few wars with sides'); }
  if (viaTemplate.size) console.log(`  Infobox kept in a template of its own (${viaTemplate.size}): ${[...viaTemplate].map(([t, tpl]) => `${t} → ${tpl}${tpls.get(tpl) ? '' : ' (not read)'}`).join(' | ')}`);
  if (refused) { problems++; console.log(`  ✗ Wikipedia refused part of the reading: ${refused}`); }
});

const y = new Date().getFullYear();
for (const year of [y, y + 1]) await section(`Wikipedia: ${year} national electoral calendar`, async () => {
  const rows = parseElectionCalendar(await wt(`${year} national electoral calendar`), String(year));
  const miss = rows.filter((r: any) => !r.countryId);
  console.log(`  ${rows.length} entries, ${miss.length} not matched (${[...new Set(miss.map((r: any) => r.country))].join(', ')})`);
  for (const r of rows.filter((r: any) => r.date >= new Date().toISOString().slice(0, 10)).slice(0, 6)) console.log(`    • ${r.date} ${r.country} — ${r.office}${r.nonSovereign ? ' (non-sovereign)' : ''}`);
  if (!rows.length) { problems++; console.log('  ✗ no entries parsed'); }
});

// ───────────── Central banks: decision days read from each bank's schedule page ─────────────
const B = await imp('server/bankSchedules.ts');
const EC = await imp('server/econCalendar.ts');
console.log('\nCentral-bank schedule pages');
for (const bank of EC.BANK_SCHEDULES as { area: string; bank: string; url: string; dates: string[] }[]) {
  if (!B.hasSchedulePage(bank.area)) { console.log(`  – ${bank.bank}: no page reader; the checked list is used (${bank.dates.length} dates, last ${bank.dates.at(-1)})`); continue; }
  try {
    const read = (await B.readSchedulePage(bank.area, bank.url, { maxAgeSec: 1 })).data as { dates: string[]; years: number[]; notes: string[] };
    const verdict = B.acceptSchedule(read.dates, bank.dates, Date.now(), read.years);
    const extra = read.dates.filter((d) => !bank.dates.includes(d) && d > (bank.dates.at(-1) || ''));
    if (!verdict.ok) { problems++; console.log(`  ✗ ${bank.bank}: page reading not usable — ${verdict.reason}. Read: ${read.dates.join(', ') || '(nothing)'}`); continue; }
    const doubts = [...verdict.moved.map((m: any) => `${m.checked} moved to ${m.page}`), ...verdict.missing.map((d: string) => `${d} not on the page`)];
    if (doubts.length) problems++;
    console.log(`  ${doubts.length ? '✗' : '✓'} ${bank.bank}: ${read.dates.length} dates on the page (${read.dates[0]} … ${read.dates.at(-1)}), years with a full schedule: ${read.years.sort().join(', ') || 'none'}${doubts.length ? `; checked dates in doubt: ${doubts.join(', ')}` : '; every checked date among them'}${verdict.dropped.length ? `; dropped as too far ahead: ${verdict.dropped.join(', ')}` : ''}${extra.length ? `; adds ${extra.join(', ')}` : ''}${read.notes.length ? ` — “${read.notes[0]}”` : ''}`);
  } catch (e: any) { problems++; console.log(`  ✗ ${bank.bank}: ${e.message}`); }
}

// ───────────── Release calendars: one reader per agency ─────────────
const RC = await imp('server/releaseCalendars.ts');
console.log('\nRelease calendars (each read as its job reads it)');
for (const def of RC.READERS as any[]) {
  if (def.id === 'fred' && !(process.env.FRED_API_KEY || '').trim()) { console.log(`  – ${def.label}: not read (FRED_API_KEY not set)`); continue; }
  try {
    const r = await RC._test.runReader(def, { reason: 'manual', now: Date.now(), gapMs: 0, maxAgeSec: 1 });
    const reading = RC.reading(def.id);
    const ahead = r.newest ? Math.round((Date.parse(`${r.newest}T12:00:00Z`) - Date.now()) / 86400_000) : undefined;
    const thin = ahead !== undefined && ahead < def.aheadDays;
    const empty = !reading?.dates.length && def.id !== 'statcan';
    if (!r.fresh || empty) problems++;
    console.log(`  ${r.fresh && !empty ? (thin ? '!' : '✓') : '✗'} ${def.label}: ${r.detail}`);
    for (const [ind, c] of Object.entries(reading?.coverage || {}) as [string, { from: string; to: string }][]) console.log(`      ${ind}: ${c.from} to ${c.to}`);
  } catch (e: any) { problems++; console.log(`  ✗ ${def.label}: ${e.message}`); }
}
console.log('\nResult sources');
for (const [label, run] of [
  ['Eurostat flash HICP (prc_hicp_fpd)', async () => { const s = EC.parseJsonStatSeries(await fetchJson(EC.EA_HICP.flash)); return `${s.length} months, newest ${s.at(-1)?.t} = ${s.at(-1)?.v}`; }],
  ['ONS CPI annual rate (D7G7)', async () => { const s = EC.parseOnsSeries(await fetchJson(EC.ONS_CPI_URL)); return `newest ${s.points.at(-1)?.t} = ${s.points.at(-1)?.v}; next release ${s.nextRelease}`; }],
  ['Statistics Canada CPI index (vector 41690973)', async () => { const { postJson } = RC; const s = EC.parseStatcanCpi(await postJson(EC.STATCAN_WDS, JSON.stringify([{ vectorId: 41690973, latestN: 14 }]))); return `newest ${s.points.at(-1)?.t} = ${s.points.at(-1)?.v} (released ${s.points.at(-1)?.released}); year on year ${s.yoy(s.points.length - 1)}%`; }],
] as [string, () => Promise<string>][]) {
  try { console.log(`  ✓ ${label}: ${await run()}`); } catch (e: any) { problems++; console.log(`  ✗ ${label}: ${e.message}`); }
}

// ───────────── Wikidata: organizations, then their upcoming meetings ─────────────
const C = await imp('server/web/connectors.ts');
await imp('server/web/wikidata.ts');
const EV = await imp('server/web/events.ts');
console.log('\nWikidata: organizations and their meetings');
for (const id of ['wikidata-organizations', 'wikidata-events']) {
  const r = await C.runConnector(id);
  console.log(`  ${r?.ok ? '✓' : '✗'} ${id}: ${r?.detail}`);
  if (!r?.ok) problems++;
}
for (const e of (EV.liveOrgEvents() as { start: string; end?: string; title: string; placeIds: string[]; location?: string }[]).slice(0, 12)) console.log(`    • ${e.start}${e.end ? `–${e.end}` : ''} ${e.title}${e.location ? ` — ${e.location}` : ''} [${e.placeIds.join(', ')}]`);

// ───────────── World Bank vs IMF: the same figure from both ─────────────
const AG = await imp('server/agreement.ts');
console.log('\nWorld Bank vs IMF cross-checks');
try {
  await AG.refreshAgreement();
  const st = AG.agreementStatus(), sum = AG.agreementSummary(8);
  console.log(`  ${st ? '✓' : '✗'} ${JSON.stringify(st)}`);
  if (!st) problems++;
  for (const row of (sum?.conflicts || sum?.rows || []).slice(0, 8)) console.log(`    • ${JSON.stringify(row).slice(0, 220)}`);
} catch (e: any) { problems++; console.log(`  ✗ ${e.message}`); }

// ───────────── What the network gate saw ─────────────
const NET = await imp('server/net.ts');
console.log('\nHosts contacted');
for (const h of NET.hostHealth() as { host: string; state: string; requests: number; retries: number; lastError?: string }[]) console.log(`  ${h.state === 'ok' ? '✓' : '✗'} ${h.host}: ${h.requests} requests, ${h.retries} retried${h.lastError ? ` — last error: ${h.lastError}` : ''}`);
console.log(problems ? `\n${problems} problem(s) found` : '\nAll live sources read as expected');
process.exit(problems ? 1 : 0);
