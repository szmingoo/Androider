import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
const root = process.cwd(), dataPath = path.join(root, '.test-data', `stability-long-${Date.now()}`);
fs.mkdirSync(dataPath, { recursive: true });
const bundle = path.join(dataPath, 'runner.mjs');
await build({ entryPoints: ['src/main/stability.ts'], outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { StabilityRunner } = await import(pathToFileURL(bundle).href);
let last = -1;
const runner = new StabilityRunner(dataPath, path.join(root, 'tools/platform-tools/adb.exe'), path.join(root, 'tools/kea2-runtime'), path.join(root, 'scripts/kea2-bridge.py'), update => {
  const bucket = Math.floor(update.session.steps / 50);
  if (bucket > last) { last = bucket; console.log(JSON.stringify({ status: update.session.status, steps: update.session.steps })); }
});
try {
  const record = runner.start({ id: '127.0.0.1:16384', label: 'MuMu regression', state: 'device' }, 'com.appauto.testlab', { minutes: 5, throttleMs: 300, maxEvents: 0, monitorPerformance: true });
  const deadline = Date.now() + 420000;
  while (runner.active) { if (Date.now() > deadline) throw new Error('long test exceeded seven minutes'); await new Promise(resolve => setTimeout(resolve, 500)); }
  const result = runner.read(record.id);
  fs.writeFileSync(path.join(root, 'test-results/stability-long-result.json'), JSON.stringify(result, null, 2));
  assert.equal(result.status, 'completed', result.error); assert(result.nativeReportReady); assert(result.steps > 250); assert(result.performance.samples.length > 100); assert(!result.performanceError, result.performanceError);
  const next = runner.start({ id: result.deviceId, label: 'MuMu regression', state: 'device' }, result.packageName, { minutes: 1, throttleMs: 300, maxEvents: 3, monitorPerformance: true });
  while (runner.active) await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(runner.read(next.id).status, 'completed', runner.read(next.id).error);
  console.log('PASS: full five-minute run with CPU/memory, over 250 events, native report, and immediate rerun.');
} finally { await runner.stopActive(); }
