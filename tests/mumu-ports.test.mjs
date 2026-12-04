import { test } from 'node:test';
import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

fs.mkdirSync(path.join(process.cwd(), '.test-data'), { recursive: true });
const directory = fs.mkdtempSync(path.join(process.cwd(), '.test-data', 'mumu-ports-'));
async function load(source, name) {
  const outfile = path.join(directory, `${name}.mjs`);
  await build({ entryPoints: [source], outfile, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
  return import(pathToFileURL(outfile).href);
}
const { vmConfigAddress, legacyAddresses, repairMumuConfigs, listMumuInstances, setMumuPower } = await load('src/main/mumu-ports.ts', 'ports');
const { discoverDevices } = await load('src/main/adb.ts', 'adb-discovery');
const { restoreTestLabForwarding } = await load('src/main/testlab-connection.ts', 'testlab-connection');

test('the VM config and legacy fallbacks provide local ADB addresses', () => {
  assert.equal(vmConfigAddress({ vm: { nat: { port_forward: { adb: { host_port: '16384' } } } } }), '127.0.0.1:16384');
  assert.equal(vmConfigAddress({}), undefined);
  assert.equal(vmConfigAddress({ vm: { nat: { port_forward: { adb: { host_port: '70000' } } } } }), undefined);
  assert.ok(legacyAddresses().includes('127.0.0.1:16384'));
  assert.ok(legacyAddresses().includes('127.0.0.1:5555'));
});

test('lists stopped MuMu instances and powers only the selected instance', async t => {
  if (process.platform !== 'win32') return t.skip('MuMu Manager for Windows');
  const root = fs.mkdtempSync(path.join(directory, 'mumu-power-'));
  const manager = path.join(root, 'nx_main', 'MuMuManager.exe');
  fs.mkdirSync(path.dirname(manager));
  fs.writeFileSync(manager, '');
  const operations = [];
  const instances = {
    '0': { index: '0', name: 'Stopped handset', android_version: '12.0', is_process_started: false, is_android_started: false },
    '1': { index: '1', name: 'Running handset', android_version: '15.0', adb_port: 16416, is_process_started: true, is_android_started: true }
  };
  let failed = false;
  t.mock.method(childProcess, 'execFile', (file, args, _options, callback) => {
    const reply = out => queueMicrotask(() => callback(null, out, ''));
    if (String(file).endsWith('reg.exe')) return reply(`    InstallLocation    REG_SZ    ${root}\r\n`);
    if (file === manager && args[0] === 'info') return reply(JSON.stringify(args[2] === 'all' ? instances : instances[args[2]]));
    if (file === manager && args[0] === 'control') {
      operations.push(args.slice(2));
      if (failed) return reply(JSON.stringify({ [args[2]]: { errcode: 42, errmsg: 'Could not power off' } }));
      instances[args[2]].is_process_started = args[3] === 'launch';
      return reply(JSON.stringify({ [args[2]]: { errcode: 0 } }));
    }
    if (args[0] === 'connect') operations.push(args);
    return reply('');
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  assert.deepEqual((await listMumuInstances()).map(({ name, state }) => ({ name, state })), [
    { name: 'Stopped handset', state: 'stopped' }, { name: 'Running handset', state: 'running' }
  ]);
  await discoverDevices('adb');
  assert.ok(!operations.some(args => args[0] === 'connect' && args[1] === '127.0.0.1:16384'));
  operations.length = 0;
  const launch = setMumuPower('0', true);
  assert.equal(setMumuPower('0', true), launch);
  assert.throws(() => setMumuPower('0', false), /正在开关机/);
  await launch;
  assert.equal((await listMumuInstances())[0].state, 'starting');
  instances['0'].is_android_started = true;
  await setMumuPower('0', true);
  await setMumuPower('1', true);
  assert.throws(() => setMumuPower('all', false), /编号无效/);
  failed = true;
  await assert.rejects(setMumuPower('0', false), /42.*Could not power off/);
  failed = false;
  instances['0'].is_android_started = false;
  await setMumuPower('0', false);
  assert.deepEqual(operations, [['0', 'launch'], ['0', 'shutdown'], ['0', 'shutdown']]);
  assert.deepEqual((await listMumuInstances()).map(instance => instance.state), ['stopped', 'running']);
});

test('detection connects to the live MuMu ports instead of a fixed 16384 sweep', async t => {
  const root = fs.mkdtempSync(path.join(directory, 'mumu-root-'));
  fs.mkdirSync(path.join(root, 'nx_main'), { recursive: true });
  const manager = path.join(root, 'nx_main', 'MuMuManager.exe');
  fs.writeFileSync(manager, '');
  const connects = [];
  t.mock.method(childProcess, 'execFile', (file, args, _options, callback) => {
    const reply = (out = '') => queueMicrotask(() => callback(null, out, ''));
    if (String(file).endsWith('reg.exe')) return reply(`\r\n    InstallLocation    REG_SZ    ${root}\r\n`);
    if (String(file) === manager) return reply(JSON.stringify({ '0': { adb_host_ip: '127.0.0.1', adb_port: 16384 }, '1': { adb_port: 17439 } }));
    if (args[0] === 'start-server') return reply('');
    if (args[0] === 'connect') { connects.push(args[1]); return reply('connected'); }
    if (args[0] === 'disconnect') return reply('');
    if (args[0] === 'devices') return reply('List of devices attached\r\n127.0.0.1:16384\tdevice product:x model:M transport_id:1\r\n');
    if (args[0] === '-s') return reply('12c972dc-f488-4dea-8138-e8c7052e8c21');
    return reply('');
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });
  const devices = await discoverDevices('adb');
  assert.ok(!connects.includes('127.0.0.1:16384'), 'an existing healthy connection should be reused');
  assert.ok(connects.includes('127.0.0.1:17439'), 'second instance port must be used');
  assert.ok(connects.includes('127.0.0.1:5555'), 'the secondary ADB address must be used');
  assert.ok(!connects.includes('127.0.0.1:16416'), 'fixed 16384+32n sweep must not run when live ports exist');
  assert.equal(devices.length, 1);
  assert.equal(devices[0].id, '127.0.0.1:16384');
});

test('MuMu configs are repaired to local ADB + NAT mode, idempotently', () => {
  const customer = {
    setting: {
      other_setting: { adb_debug_setting: { mode: { choose: 'other_setting.adb_debug_setting.mode.remote_connect' } } },
      network_setting: { bridge_mode: '1', current_bridge_card: 'Intel(R) Wi-Fi 7 BE200', ip_mode: { choose: 'dhcp' } }
    }
  };
  const shell = { player: { advanced: { adb_debug: { mode: '2' } } } };
  const vm = { vm: { nat: { port_forward: { adb: { host_port: '16384' } } } } };
  repairMumuConfigs(customer, shell, vm);
  assert.equal(customer.setting.other_setting.adb_debug_setting.mode.choose, 'other_setting.adb_debug_setting.mode.local_connect');
  assert.equal(customer.setting.network_setting.bridge_mode, '0');
  assert.equal(customer.setting.network_setting.current_bridge_card, '');
  assert.equal(shell.player.advanced.adb_debug.mode, '0');
  assert.equal(vm.vm.nat.port_forward.adb.guest_ip, '10.0.2.15');
  const healthy = JSON.stringify([customer, shell, vm]);
  repairMumuConfigs(customer, shell, vm);
  assert.equal(JSON.stringify([customer, shell, vm]), healthy, 'a healthy instance must not be rewritten');
});

test('only the disconnected running instance has files backed up and configuration restarted', async t => {
  const root = fs.mkdtempSync(path.join(directory, 'mumu-heal-'));
  fs.mkdirSync(path.join(root, 'nx_main'), { recursive: true });
  const manager = path.join(root, 'nx_main', 'MuMuManager.exe');
  fs.writeFileSync(manager, '');
  const configs = path.join(root, 'vms', 'MuMuPlayer-15.0-1', 'configs');
  const otherConfigs = [path.join(root, 'vms', 'MuMuPlayer-15.0-0', 'configs'), path.join(root, 'vms', 'MuMuPlayer-12.0-2', 'configs')];
  fs.mkdirSync(configs, { recursive: true });
  fs.writeFileSync(path.join(configs, 'customer_config.json'), JSON.stringify({
    setting: {
      other_setting: { adb_debug_setting: { mode: { choose: 'other_setting.adb_debug_setting.mode.remote_connect' } } },
      network_setting: { bridge_mode: '1', current_bridge_card: 'Wi-Fi' }
    }
  }));
  fs.writeFileSync(path.join(configs, 'shell_config.json'), JSON.stringify({ player: { advanced: { adb_debug: { mode: '2' } } } }));
  fs.writeFileSync(path.join(configs, 'vm_config.json'), JSON.stringify({ vm: { nat: { port_forward: { adb: { host_port: '16416' } } } } }));
  for (const folder of otherConfigs) fs.cpSync(configs, folder, { recursive: true });
  const backups = fs.mkdtempSync(path.join(directory, 'mumu-backup-'));
  const previousBackupDir = process.env.ANDROIDER_MUMU_BACKUP_DIR;
  process.env.ANDROIDER_MUMU_BACKUP_DIR = backups;

  const controls = [], shells = [];
  t.mock.method(childProcess, 'execFile', (file, args, _options, callback) => {
    const reply = (out = '') => queueMicrotask(() => callback(null, out, ''));
    if (String(file).endsWith('reg.exe')) return reply(`\r\n    InstallLocation    REG_SZ    ${root}\r\n`);
    if (String(file) === manager) {
      if (args[0] === 'info') {
        const instances = {
          '0': { index: '0', adb_port: 16384, is_android_started: true, is_process_started: true },
          '1': { index: '1', adb_port: 16416, is_android_started: true, is_process_started: true },
          '2': { index: '2', adb_port: 16448, is_android_started: false, is_process_started: false }
        };
        return reply(JSON.stringify(args[2] === 'all' ? instances : instances[args[2]]));
      }
      if (args[0] === 'control') { controls.push(args.join(' ')); return reply('{"errcode":0}'); }
      if (args[0] === 'sh') { shells.push(args[args.length - 1]); return reply(''); }
      return reply('');
    }
    if (args[0] === 'start-server') return reply('');
    if (args[0] === 'connect' || args[0] === 'disconnect') return reply('');
    if (args[0] === 'devices') return reply('127.0.0.1:16384 device\r\n');
    if (args[0] === '-s') return reply('12c972dc-f488-4dea-8138-e8c7052e8c21');
    return reply('');
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll(); syncBuiltinESMExports();
    if (previousBackupDir === undefined) delete process.env.ANDROIDER_MUMU_BACKUP_DIR;
    else process.env.ANDROIDER_MUMU_BACKUP_DIR = previousBackupDir;
  });

  const devices = await discoverDevices('adb');
  assert.deepEqual(devices.map(device => device.id), ['127.0.0.1:16384']);
  assert.deepEqual(controls, ['control --vmindex 1 restart']);
  assert.ok(shells.some(cmd => cmd.includes('cmd connectivity airplane-mode disable')));
  const customer = JSON.parse(fs.readFileSync(path.join(configs, 'customer_config.json'), 'utf8'));
  const vm = JSON.parse(fs.readFileSync(path.join(configs, 'vm_config.json'), 'utf8'));
  assert.equal(customer.setting.network_setting.bridge_mode, '0');
  assert.equal(vm.vm.nat.port_forward.adb.guest_ip, '10.0.2.15');
  assert.equal(fs.readdirSync(backups).length, 3, 'only changed files of the affected instance must be backed up');
  for (const folder of otherConfigs) {
    const untouched = JSON.parse(fs.readFileSync(path.join(folder, 'customer_config.json'), 'utf8'));
    assert.equal(untouched.setting.network_setting.bridge_mode, '1');
  }
});

test('discovery recovers airplane mode even when an unusable ADB alias reports device', async t => {
  const root = fs.mkdtempSync(path.join(directory, 'mumu-airplane-'));
  const manager = path.join(root, 'nx_main', 'MuMuManager.exe');
  fs.mkdirSync(path.dirname(manager));
  fs.writeFileSync(manager, '');
  const operations = [];
  let airplane = true;
  const bootId = '12c972dc-f488-4dea-8138-e8c7052e8c21';
  t.mock.method(childProcess, 'execFile', (file, args, _options, callback) => {
    const reply = (out = '') => queueMicrotask(() => callback(null, out, ''));
    operations.push(args.join(' '));
    if (String(file).endsWith('reg.exe')) return reply(`    InstallLocation    REG_SZ    ${root}\r\n`);
    if (String(file) === manager) {
      if (args[0] === 'info') return reply(JSON.stringify({ '0': { adb_port: 16384, is_android_started: true } }));
      if (args[0] === 'sh' && args.at(-1).includes('cmd connectivity airplane-mode disable')) airplane = false;
      return reply();
    }
    if (args[0] === 'devices') return reply(`127.0.0.1:16384 ${airplane ? 'offline' : 'device'}\r\n127.0.0.1:5555 device\r\n`);
    if (args[0] === '-s' && !airplane) return reply(bootId);
    return reply();
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  const first = discoverDevices('adb');
  assert.equal(discoverDevices('adb'), first, 'concurrent detection must share a single recovery');
  const [device] = await first;
  assert.equal(device.id, '127.0.0.1:16384');
  assert.deepEqual(device.aliases, ['127.0.0.1:5555']);
  assert.ok(operations.includes('disconnect 127.0.0.1:16384'));
  assert.ok(operations.includes('disconnect 127.0.0.1:5555'));
  assert.equal(operations.filter(cmd => cmd.includes('cmd connectivity airplane-mode disable')).length, 1);
  assert.ok(!operations.some(cmd => cmd.startsWith('control ')), 'live recovery should not restart Android');
});

test('an unauthorized MuMu transport is shown and becomes usable after confirmation', async t => {
  const root = fs.mkdtempSync(path.join(directory, 'mumu-authorization-'));
  const manager = path.join(root, 'nx_main', 'MuMuManager.exe');
  fs.mkdirSync(path.dirname(manager));
  fs.writeFileSync(manager, '');
  const address = '127.0.0.1:16384';
  let state = 'unauthorized';
  const commands = [];
  t.mock.method(childProcess, 'execFile', (file, args, _options, callback) => {
    const reply = (out = '') => queueMicrotask(() => callback(null, out, ''));
    commands.push(args.join(' '));
    if (String(file).endsWith('reg.exe')) return reply(`    InstallLocation    REG_SZ    ${root}\r\n`);
    if (String(file) === manager && args[0] === 'info') return reply('{"0":{"adb_port":16384,"is_android_started":true}}');
    if (args[0] === 'devices') return reply(`${address} ${state}\r\n`);
    if (args[0] === '-s') return reply('12c972dc-f488-4dea-8138-e8c7052e8c21');
    return reply();
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  assert.equal((await discoverDevices('adb'))[0]?.state, 'unauthorized');
  state = 'device';
  assert.equal((await discoverDevices('adb'))[0]?.state, 'device');
  assert.ok(!commands.some(command => /^(?:disconnect|connect) 127\.0\.0\.1:16384$|^(?:sh|control) /.test(command)));
});

test('the TestLab mapping is recreated without overwriting an existing mapping', async t => {
  const id = '127.0.0.1:16384';
  const devices = [{ id, state: 'device', label: 'MuMu' }];
  const commands = [];
  let mappings = '';
  let title = 'Another app';
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ info: { title } })));
  t.mock.method(childProcess, 'execFile', (_file, args, _options, callback) => {
    const reply = (out = '') => queueMicrotask(() => callback(null, out, ''));
    commands.push(args.join(' '));
    if (args.includes('--list')) return reply(mappings);
    if (args.includes('com.androider.testlab')) return reply('package:/data/app/base.apk\n');
    return reply();
  });
  syncBuiltinESMExports();
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports(); });

  await restoreTestLabForwarding('adb', devices);
  title = 'Androider TestLab API';
  await restoreTestLabForwarding('adb', devices);
  mappings = 'host-1 tcp:8765 tcp:9999\n';
  await restoreTestLabForwarding('adb', devices);
  assert.deepEqual(commands.filter(command => command.includes('--no-rebind')), [`-s ${id} reverse --no-rebind tcp:8765 tcp:8765`]);
});
