import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const directory = path.join(process.cwd(), '.test-data', `performance-${Date.now()}`);
fs.mkdirSync(directory, { recursive: true });
const bundle = path.join(directory, 'performance.mjs');
await build({ stdin: { contents: "export * from './src/main/performance'; export * from './src/main/performance-probe';", resolveDir: process.cwd(), loader: 'ts' }, outfile: bundle, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
const { PerformanceMonitor, parseSystemCounters, parseProcessCpu, parseAppMemory, performancePoint, installedApplications, readPerformance, validatePackageName } = await import(pathToFileURL(bundle).href);
const device = { id: '127.0.0.1:16416', state: 'device', label: 'MuMu Test' };
const processStat = (pid, user, system, start = 100) => `${pid} (name with ) spaces) S ${Array.from({ length: 19 }, (_, index) => index === 10 ? user : index === 11 ? system : index === 18 ? start : 0).join(' ')}`;
const memory = (pid, pss, name = 'com.example') => `** MEMINFO in pid ${pid} [${name}] **\nTOTAL PSS: ${pss} TOTAL RSS: 99999\n`;
const reading = (ticks = 10) => ({ at: Date.now(), totalTicks: 1000 + ticks * 10, totalMemoryKb: 1024000, pssKb: 102400, processes: [{ pid: 22, ticks, startTicks: 1 }] });
async function until(predicate) {
  const deadline = Date.now() + 3000;
  while (!predicate()) { if (Date.now() > deadline) throw new Error('timed out waiting for monitor'); await new Promise(resolve => setTimeout(resolve, 10)); }
}

test('CPU counters exclude guest double counting and tolerate parentheses in process names', () => {
  assert.deepEqual(parseSystemCounters('cpu  100 20 30 400 5 6 7 8 50 60\ncpu0 0\nMemTotal: 1024000 kB'), { totalTicks: 576, totalMemoryKb: 1024000 });
  assert.deepEqual(parseProcessCpu(processStat(22, 90, 10, 77)), { pid: 22, ticks: 100, startTicks: 77 });
  assert.throws(() => parseSystemCounters('permission denied'), /无法读取/);
  assert.throws(() => parseProcessCpu('broken data'), /无法解析/);
});

test('memory aggregates application-associated processes, including custom process names', () => {
  assert.deepEqual(parseAppMemory(memory(22, '1,024') + memory(23, '2,048', 'custom.process')), [{ pid: 22, pssKb: 1024, rssKb: 99999 }, { pid: 23, pssKb: 2048, rssKb: 99999 }]);
  assert.deepEqual(parseAppMemory('** MEMINFO in pid 22 [com.example] **\nPss Private Private Swap Rss\nTotal Dirty Clean Dirty Total\n TOTAL 51413 21132 8044 0 145920\nTOTAL PSS: 51413 TOTAL RSS: 145920'), [{ pid: 22, pssKb: 51413, rssKb: 145920, ussKb: 29176 }]);
  assert.deepEqual(parseAppMemory('No process found for: com.example'), []);
  assert.throws(() => parseAppMemory('Permission denied'), /无法读取/);
  assert.throws(() => parseAppMemory('** MEMINFO in pid 22 [com.example] **\nTOTAL PSS: unavailable'), /无法解析/);
});

test('CPU uses only differences since Start and resets baseline for restarts or process changes', () => {
  const before = { ...reading(10000), at: 1000, totalTicks: 50000 };
  const after = { ...reading(10020), at: 3000, totalTicks: 50200 };
  assert.equal(performancePoint(before, undefined, 1000).cpuPercent, null, 'must not attribute lifetime CPU to the first sample');
  const point = performancePoint(after, before, 1000);
  assert.equal(point.cpuPercent, 10);
  assert.equal(point.memoryPercent, 10);
  assert.equal(point.memoryPssMb, 100);
  assert.equal(point.elapsedMs, 2000);
  assert.equal(performancePoint({ ...after, processes: [{ pid: 22, ticks: 5, startTicks: 88 }] }, before, 1000).cpuPercent, null, 'PID reuse is a new process');
  assert.equal(performancePoint({ ...after, processes: [...after.processes, { pid: 24, ticks: 999, startTicks: 99 }] }, before, 1000).cpuPercent, null);
  assert.equal(performancePoint({ ...after, processes: [], pssKb: 0 }, before, 1000).cpuPercent, 0);
  assert.equal(performancePoint({ ...after, incomplete: true }, before, 1000).cpuPercent, null);
});

test('installed app list includes system apps and collector targets the requested instance and all associated PIDs', async t => {
  const calls = [];
  t.mock.method(childProcess, 'execFile', (_file, args, _options, callback) => {
    calls.push(args);
    assert.equal(args[1], device.id);
    const command = args.slice(3).join(' ');
    const output = command === 'pm list packages' ? 'package:android\npackage:com.example\npackage:com.example\n'
      : command === 'cat /proc/stat /proc/meminfo' ? 'cpu 1 2 3 400\nMemTotal: 1024000 kB\n'
      : command === 'dumpsys meminfo -s com.example' ? memory(22, 1024) + memory(23, 2048, 'custom.process')
      : command === 'cat /proc/22/stat' ? processStat(22, 10, 2)
      : command === 'cat /proc/23/stat' ? processStat(23, 20, 3) : assert.fail(command);
    queueMicrotask(() => callback(null, output, ''));
  });
  syncBuiltinESMExports(); t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  assert.deepEqual(await installedApplications('adb', device.id), [{ packageName: 'android' }, { packageName: 'com.example' }]);
  const sample = await readPerformance('adb', device.id, 'com.example');
  assert.equal(sample.pssKb, 3072); assert.equal(sample.processes.length, 2);
  assert.deepEqual(sample.processes.map(p => p.ticks), [12, 23]);
  assert.throws(() => validatePackageName('com.example; rm -rf /'), /包名无效/);
  assert.equal(calls.length, 5);
});

test('stopping aborts in-flight sampling and preserves the exact stopped curve across reloads', async t => {
  const folder = path.join(directory, 'stop');
  let calls = 0, release, pendingSignal;
  const probe = async (_adb, _id, _pkg, signal) => {
    calls++;
    if (calls === 1) return reading(10);
    pendingSignal = signal;
    return new Promise(resolve => { release = () => resolve(reading(20)); });
  };
  const monitor = new PerformanceMonitor(folder, 'adb', () => {}, probe, 10);
  t.after(() => monitor.stopActive());
  const started = monitor.start(device, 'com.example');
  assert.equal(started.samples.length, 0);
  assert.throws(() => monitor.start(device, 'com.other'), /已有性能监控/);
  await until(() => release);
  const stopped = monitor.stop(started.id);
  assert(pendingSignal.aborted); assert.equal(stopped.status, 'completed'); assert.equal(stopped.samples.length, 1);
  release(); await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(calls, 2); assert.equal(monitor.read(started.id).samples.length, 1);
  const restored = new PerformanceMonitor(folder, 'adb', () => {}, probe, 10);
  assert.deepEqual(restored.read(started.id), stopped);
  assert.equal(restored.state().activeId, undefined);
});

test('failed device reads stop the session without losing collected points or scheduling more work', async t => {
  let calls = 0;
  const monitor = new PerformanceMonitor(path.join(directory, 'failure'), 'adb', () => {}, async () => { if (++calls > 1) throw new Error('device offline'); return reading(); }, 10);
  t.after(() => monitor.stopActive());
  const record = monitor.start(device, 'com.example');
  await until(() => !monitor.state().activeId);
  const failed = monitor.read(record.id);
  assert.equal(failed.status, 'failed'); assert.match(failed.error, /device offline/); assert.equal(failed.samples.length, 1);
  await new Promise(resolve => setTimeout(resolve, 30)); assert.equal(calls, 2);
});

test('interrupted history recovers journaled points and ignores only an incomplete trailing write', async t => {
  const folder = path.join(directory, 'recovery');
  let ticks = 0;
  const monitor = new PerformanceMonitor(folder, 'adb', () => {}, async () => reading(++ticks * 10), 10);
  t.after(() => monitor.stopActive());
  const record = monitor.start(device, 'com.example');
  const metadata = fs.readFileSync(path.join(folder, 'performance', record.id + '.json'), 'utf8');
  await until(() => monitor.read(record.id).samples.length >= 2);
  const stopped = monitor.stop(record.id);
  fs.writeFileSync(path.join(folder, 'performance', record.id + '.json'), metadata);
  fs.appendFileSync(path.join(folder, 'performance', record.id + '.jsonl'), '{"at":');
  const restored = new PerformanceMonitor(folder, 'adb', () => {});
  const recovered = restored.read(record.id);
  assert.equal(recovered.status, 'interrupted'); assert.equal(recovered.samples.length, stopped.samples.length);
  assert.equal(recovered.sampleCount, stopped.sampleCount); assert.equal(recovered.peakCpuPercent, stopped.peakCpuPercent);
  assert.equal(restored.state().activeId, undefined);
});
