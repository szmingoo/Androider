import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
const directory = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'devices-'));
async function load(source, name) {
  const outfile = path.join(directory, `${name}.mjs`);
  await build({ entryPoints: [source], outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
  return import(pathToFileURL(outfile).href);
}
const { listDevices, onlineDevices, readDeviceLogs, adbCommand } = await load('src/main/adb.ts', 'adb');
const { findDevice, selectedDeviceIds } = await load('src/shared/devices.ts', 'selection');
const { labelMumuDevices } = await load('src/main/mumu-models.ts', 'mumu-models');
const bootA = '12c972dc-f488-4dea-8138-e8c7052e8c21';
const bootB = '8818a1aa-1234-4567-abcd-0123456789ab';
const aliases = ['emulator-5554', '127.0.0.1:7555', '127.0.0.1:16384'];

test('ADB timeout and cancellation have distinct actionable errors without raw executable commands', async t => {
  t.mock.method(childProcess, 'execFile', (_file, _args, _options, callback) => {
    queueMicrotask(() => callback(Object.assign(new Error('Command failed: secret-path'), { killed: true, signal: 'SIGTERM' }), '', ''));
  });
  syncBuiltinESMExports(); t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  await assert.rejects(() => adbCommand('adb', ['-s', 'device-a', 'shell', 'echo', 'test'], 5000), error => /超时/.test(error.message) && /5 秒/.test(error.message) && !/secret-path/.test(error.message));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(() => adbCommand('adb', ['-s', 'device-a', 'shell', 'echo', 'test'], 5000, controller.signal), /已取消/);
});

function mockAdb(t, connections, identities) {
  const queries = [];
  t.mock.method(childProcess, 'execFile', (_file, args, _options, callback) => {
    if (args[0] === 'devices') {
      const output = 'List of devices attached\r\n' + connections.map(([id, state = 'device']) => `${id}\t${state} product:manet model:23117RK66C transport_id:1`).join('\r\n');
      queueMicrotask(() => callback(null, output, ''));
    } else {
      assert.deepEqual(args.slice(2), ['shell', 'cat', '/proc/sys/kernel/random/boot_id']);
      queries.push(args[1]);
      const identity = identities[args[1]];
      queueMicrotask(() => callback(identity instanceof Error ? identity : null, identity instanceof Error ? '' : identity || '', ''));
    }
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  return queries;
}

test('three ADB aliases collapse into one MuMu instance with a stable per-instance address', async t => {
  const connections = aliases.map(id => [id]);
  mockAdb(t, connections, Object.fromEntries(aliases.map(id => [id, bootA + '\r\n'])));
  const devices = await listDevices('adb');
  assert.equal(devices.length, 1);
  assert.equal(devices[0].id, '127.0.0.1:16384');
  assert.deepEqual(new Set(devices[0].aliases), new Set(['emulator-5554', '127.0.0.1:7555']));
  connections.reverse();
  assert.deepEqual(await listDevices('adb'), devices, 'ADB enumeration order must not change the selected address');
  assert.deepEqual(selectedDeviceIds(devices, aliases), ['127.0.0.1:16384'], 'saved selections and run targets must collapse together');
  assert.equal(findDevice(devices, 'localhost:7555')?.id, '127.0.0.1:16384', 'manual alias connection must find the displayed device');
});

test('two running instances of the same model remain separate', async t => {
  mockAdb(t, [...aliases.map(id => [id]), ['127.0.0.1:16416'], ['emulator-5556']], {
    ...Object.fromEntries(aliases.map(id => [id, bootA])), '127.0.0.1:16416': bootB, 'emulator-5556': bootB
  });
  const devices = await listDevices('adb');
  assert.deepEqual(devices.map(device => device.id), ['127.0.0.1:16384', '127.0.0.1:16416']);
  assert.deepEqual(selectedDeviceIds(devices, ['127.0.0.1:7555', 'emulator-5554', 'emulator-5556']), devices.map(device => device.id));
});

test('unreadable or invalid identities do not hide connections, offline devices are not queried', async t => {
  const connections = [['127.0.0.1:16384'], ['127.0.0.1:16416'], ['127.0.0.1:16448'], ['offline-device', 'offline'], ['unauthorized-device', 'unauthorized']];
  const queries = mockAdb(t, connections, { '127.0.0.1:16384': new Error('permission denied'), '127.0.0.1:16416': '', '127.0.0.1:16448': 'cat: permission denied' });
  const devices = await listDevices('adb');
  assert.deepEqual(devices.map(device => [device.id, device.state]), connections.map(([id, state = 'device']) => [id, state]));
  assert.deepEqual(queries, connections.slice(0, 3).map(([id]) => id));
  assert.deepEqual(selectedDeviceIds(devices, ['offline-device', 'unauthorized-device', 'missing']), []);
});

test('device detection exposes only running connections that can be selected', async t => {
  mockAdb(t, [['127.0.0.1:16384'], ['127.0.0.1:16416', 'offline'], ['unauthorized-device', 'unauthorized']], { '127.0.0.1:16384': bootA });
  const devices = await listDevices('adb');
  assert.deepEqual(onlineDevices(devices).map(device => device.id), ['127.0.0.1:16384']);
  assert.deepEqual(selectedDeviceIds(onlineDevices(devices), ['127.0.0.1:16416', 'unauthorized-device']), []);
});

test('MuMu cards use the configured phone name and code, including when the instance is offline', () => {
  const devices = [
    { id: '127.0.0.1:16384', state: 'offline', label: '23117RK66C' },
    { id: 'emulator-5556', aliases: ['localhost:19490'], state: 'device', label: 'PGT-AN10' },
    { id: '127.0.0.1:16448', state: 'offline', label: 'PGBM10' }
  ];
  const instances = { '0': {}, '1': { adb_host_ip: '127.0.0.1', adb_port: 19490 } };
  const settings = {
    '0': { phone_brand: 'Redmi', phone_model: 'K70 Pro', phone_miit: '23117RK66C' },
    '1': { phone_brand: 'HONOR', phone_model: 'Magic5 Pro', phone_miit: 'PGT-AN10' }
  };
  assert.deepEqual(labelMumuDevices(devices, instances, settings), [
    { ...devices[0], label: 'Redmi K70 Pro · 23117RK66C' },
    { ...devices[1], label: 'HONOR Magic5 Pro · PGT-AN10' },
    devices[2]
  ]);
});

test('device logs remain isolated by instance and use bounded read-only commands', async t => {
  const calls = [];
  t.mock.method(childProcess, 'execFile', (_file, args, options, callback) => {
    calls.push(args);
    assert.equal(options.timeout, 8000);
    assert.deepEqual(args.slice(2), ['logcat', '-b', 'main', '-b', 'system', '-b', 'crash', '-v', 'threadtime', '-d', '-t', '1000']);
    queueMicrotask(() => callback(null, `log from ${args[1]}\n`, ''));
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const ids = ['127.0.0.1:16384', '127.0.0.1:16416'];
  const logs = await Promise.all(ids.map(id => readDeviceLogs('adb', id, 'recent')));
  assert.deepEqual(calls.map(args => args.slice(0, 2)), ids.map(id => ['-s', id]));
  for (const [index, snapshot] of logs.entries()) {
    assert.equal(snapshot.deviceId, ids[index]);
    assert.equal(snapshot.text, `log from ${ids[index]}\n`);
    assert.equal(snapshot.truncated, false);
    assert(!Number.isNaN(Date.parse(snapshot.capturedAt)));
  }
});

test('crash logs can be empty, invalid buffers never reach ADB and failures propagate', async t => {
  let calls = 0;
  t.mock.method(childProcess, 'execFile', (_file, args, _options, callback) => {
    calls++;
    assert.deepEqual(args.slice(2), ['logcat', '-b', 'crash', '-v', 'threadtime', '-d', '-t', '1000']);
    queueMicrotask(() => callback(calls === 2 ? new Error('offline') : null, '', calls === 2 ? 'device offline' : ''));
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const snapshot = await readDeviceLogs('adb', 'device-a', 'crash');
  assert.equal(snapshot.text, '');
  await assert.rejects(readDeviceLogs('adb', 'device-a', 'all -c'), /日志类型无效/);
  assert.equal(calls, 1);
  await assert.rejects(readDeviceLogs('adb', 'device-a', 'crash'), /device offline/);
});

test('oversized logs keep a bounded tail and explicitly report truncation', async t => {
  t.mock.method(childProcess, 'execFile', (_file, _args, _options, callback) => queueMicrotask(() => callback(null, 'old\n'.repeat(150000) + 'latest log\n', '')));
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const snapshot = await readDeviceLogs('adb', 'device-a', 'recent');
  assert(snapshot.truncated);
  assert(snapshot.text.length <= 500000);
  assert(snapshot.text.endsWith('latest log\n'));
});
