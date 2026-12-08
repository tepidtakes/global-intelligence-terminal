// Finds offline checks that race the cache's background writes: each fs.promises.writeFile starts SLOW_WRITE_MS (default 50) late and each readFile SLOW_READ_MS (default 100) late, as on a busy disk.
// Use: NODE_OPTIONS="--require ./scripts/slow-disk.cjs" npm run check:<name> (with a clock shift: NODE_OPTIONS="--require ./scripts/shift-date.cjs --require ./scripts/slow-disk.cjs")
const fs = require('node:fs');
const realW = fs.promises.writeFile, realR = fs.promises.readFile;
const wms = Number(process.env.SLOW_WRITE_MS ?? 50), rms = Number(process.env.SLOW_READ_MS ?? 100);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
fs.promises.writeFile = async function (...a) { await wait(wms); return realW.apply(fs.promises, a); };
fs.promises.readFile = async function (...a) { await wait(rms); return realR.apply(fs.promises, a); };
