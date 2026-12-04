import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { atomicWrite } from './atomic-write';
import type { MumuInstanceInfo } from '../shared/types';

const registryKeys = [
  'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\MuMuPlayer',
  'HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\MuMuPlayer',
  'HKCU\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\MuMuPlayer'
];
const configNames = ['customer_config.json', 'shell_config.json', 'vm_config.json'] as const;
const localConnect = 'other_setting.adb_debug_setting.mode.local_connect';
const vmsFolder = /^MuMuPlayer-(\d+(?:\.\d+)*?)-(\d+)$/i;
export const secondaryMumuAddresses = ['127.0.0.1:5555', '127.0.0.1:7555'];

type ManagerInstance = {
  adb_host_ip?: unknown;
  adb_port?: unknown;
  android_version?: string;
  is_android_started?: boolean;
  is_process_started?: boolean;
  name?: string;
  player_state?: string;
  pid?: number;
};

export type MumuInstance = MumuInstanceInfo & {
  configDir?: string;
  pid?: number;
};

function run(file: string, args: string[], timeout = 3000): Promise<string> {
  return new Promise((resolve, reject) => execFile(file, args, { encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 1024 * 1024 }, (error, stdout) => error ? reject(error) : resolve(stdout)));
}

async function existingFile(file: string) {
  try { if ((await fs.stat(file)).isFile()) return file; } catch { /* Try the next installation location. */ }
}

export async function findMumuManager(): Promise<string | undefined> {
  if (process.platform !== 'win32') return;
  const override = process.env.ANDROIDER_MUMU_MANAGER;
  if (override && await existingFile(override)) return override;
  const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  const candidates = await Promise.all(registryKeys.map(async key => {
    try {
      const output = await run(path.join(system32, 'reg.exe'), ['query', key, '/v', 'InstallLocation']);
      const root = output.match(/^\s*InstallLocation\s+REG_(?:EXPAND_)?SZ\s+([^\r\n]+)$/m)?.[1]?.trim();
      if (root && path.isAbsolute(root)) return existingFile(path.join(root, 'nx_main', 'MuMuManager.exe'));
    } catch { /* Try the other registry views. */ }
  }));
  const registered = candidates.find(Boolean);
  if (registered) return registered;
  try {
    const powershell = path.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const output = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; (Get-Process -Name MuMuNxMain,MuMuNxDevice -ErrorAction SilentlyContinue).Path']);
    for (const file of output.trim().split(/\r?\n/)) {
      if (!path.isAbsolute(file)) continue;
      const root = path.dirname(file).replace(/[\\/](?:nx_main|nx_device[\\/][^\\/]+[\\/]shell)$/i, '');
      const manager = await existingFile(path.join(root, 'nx_main', 'MuMuManager.exe'));
      if (manager) return manager;
    }
  } catch { /* Legacy detection can still use local ADB addresses. */ }
}

function validPort(value: unknown): number | undefined {
  const port = typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : 0;
  return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : undefined;
}

function managerAddress(info: ManagerInstance): string | undefined {
  const port = validPort(info.adb_port);
  if (!port) return;
  if (info.adb_host_ip === '::1' || info.adb_host_ip === '[::1]') return `[::1]:${port}`;
  return `127.0.0.1:${port}`;
}

export function vmConfigAddress(config: unknown): string | undefined {
  const port = validPort((config as { vm?: { nat?: { port_forward?: { adb?: { host_port?: unknown } } } } })?.vm?.nat?.port_forward?.adb?.host_port);
  return port ? `127.0.0.1:${port}` : undefined;
}

export function legacyAddresses(): string[] {
  return [...Array.from({ length: 32 }, (_, index) => `127.0.0.1:${16384 + index * 32}`), ...secondaryMumuAddresses];
}

async function readJson(file: string) {
  const text = await fs.readFile(file, 'utf8');
  return { text, data: JSON.parse(text.replace(/^\uFEFF/, '')) };
}

async function readManagerInfo(manager: string, index = 'all'): Promise<Record<string, ManagerInstance> | undefined> {
  try {
    const output = JSON.parse((await run(manager, ['info', '--vmindex', index])).replace(/^\uFEFF/, ''));
    if (output && typeof output === 'object' && !('errcode' in output) && !Number(output.error_code)) {
      if (/^\d+$/.test(String(output.index))) return { [output.index]: output };
      return output;
    }
  } catch { /* The manager may be busy while instances are starting. */ }
}

const androidStarted = (info: ManagerInstance) => info.is_android_started === true || info.player_state === 'start_finished';
const instanceState = (info: ManagerInstance): MumuInstanceInfo['state'] => androidStarted(info) ? 'running' : info.is_process_started === false ? 'stopped' : 'starting';

export async function readMumuInstances() {
  const manager = await findMumuManager();
  if (!manager) return { manager, instances: [], addresses: legacyAddresses() };

  const vms = path.join(path.dirname(path.dirname(manager)), 'vms');
  const [output, entries] = await Promise.all([
    readManagerInfo(manager),
    fs.readdir(vms, { withFileTypes: true }).catch(() => [])
  ]);
  const folders = await Promise.all(entries.flatMap(entry => {
    const match = entry.isDirectory() && entry.name.match(vmsFolder);
    if (!match) return [];
    return [(async () => {
      const [, version, index] = match;
      const dir = path.join(vms, entry.name, 'configs');
      const address = await readJson(path.join(dir, 'vm_config.json')).then(config => vmConfigAddress(config.data)).catch(() => undefined);
      return { version, index, dir, address };
    })()];
  }));

  if (!output) {
    const addresses = folders.flatMap(folder => folder.address ? [folder.address] : []);
    return { manager, instances: [], addresses: addresses.length ? [...new Set([...addresses, ...secondaryMumuAddresses])] : legacyAddresses() };
  }

  const instances = Object.entries(output).flatMap(([index, info]): MumuInstance[] => {
    if (!/^\d+$/.test(index) || !info || typeof info !== 'object') return [];
    const matches = folders.filter(folder => folder.index === index);
    const exact = matches.find(folder => folder.version === info.android_version);
    const folder = exact || (matches.length === 1 ? matches[0] : undefined);
    const addresses = [managerAddress(info), folder?.address].filter((address): address is string => Boolean(address));
    const defaultPort = validPort(16384 + Number(index) * 32);
    if (!addresses.length && defaultPort) addresses.push(`127.0.0.1:${defaultPort}`);
    return [{ index, name: typeof info.name === 'string' && info.name.trim() || `MuMu 实例 ${index}`,
      androidVersion: info.android_version, state: instanceState(info), addresses: [...new Set(addresses)], configDir: folder?.dir, pid: info.pid }];
  });
  const addresses = instances.filter(instance => instance.state !== 'stopped').flatMap(instance => instance.addresses);
  return { manager, instances, addresses: addresses.length ? [...new Set([...addresses, ...secondaryMumuAddresses])] : [] };
}

export async function listMumuInstances(): Promise<MumuInstanceInfo[]> {
  const { instances } = await readMumuInstances();
  return instances.map(({ index, name, androidVersion, state, addresses }) => ({ index, name, androidVersion, state, addresses }));
}

const pendingPowerChanges = new Map<string, { poweredOn: boolean; done: Promise<void> }>();

export function setMumuPower(index: string, poweredOn: boolean): Promise<void> {
  if (typeof index !== 'string' || !/^\d{1,9}$/.test(index)) throw new Error('MuMu 实例编号无效。');
  if (typeof poweredOn !== 'boolean') throw new Error('MuMu 开关机操作无效。');
  const pending = pendingPowerChanges.get(index);
  if (pending) {
    if (pending.poweredOn !== poweredOn) throw new Error('该实例正在开关机，请稍候再试。');
    return pending.done;
  }
  const done = changeMumuPower(index, poweredOn).finally(() => pendingPowerChanges.delete(index));
  pendingPowerChanges.set(index, { poweredOn, done });
  return done;
}

async function changeMumuPower(index: string, poweredOn: boolean) {
  const manager = await findMumuManager();
  if (!manager) throw new Error('未找到 MuMuPlayer，请确认已安装模拟器。');
  const current = (await readManagerInfo(manager, index))?.[index];
  if (!current) throw new Error(`无法读取 MuMu 实例 ${index}，请重新检测模拟器。`);
  const isPoweredOn = (info: ManagerInstance) => instanceState(info) !== 'stopped';
  if (isPoweredOn(current) === poweredOn) return;

  const actionName = poweredOn ? '启动' : '关机';
  const output = await run(manager, ['control', '--vmindex', index, poweredOn ? 'launch' : 'shutdown'], 30000);
  let response;
  try { response = JSON.parse(output.replace(/^\uFEFF/, '')); } catch { /* Some versions return no JSON on success. */ }
  const result = response?.[index] ?? response;
  const code = Number(result?.error_code ?? result?.errcode) || 0;
  if (code) throw new Error(`MuMu 实例 ${index} ${actionName}失败（${code}）。${String(result.error_msg ?? result.errmsg ?? '').trim()}`);

  const deadline = Date.now() + 15000;
  do {
    const info = (await readManagerInfo(manager, index))?.[index];
    if (info && isPoweredOn(info) === poweredOn) return;
    await delay(500);
  } while (Date.now() < deadline);
  throw new Error(`MuMu 实例 ${index} ${actionName}后未更新状态，请重新检测。`);
}

export function repairMumuConfigs(customer: any, shell: any, vm: any) {
  const mode = customer?.setting?.other_setting?.adb_debug_setting?.mode;
  if (mode && typeof mode === 'object') mode.choose = localConnect;
  const network = customer?.setting?.network_setting;
  if (network && typeof network === 'object') {
    if ('bridge_mode' in network) network.bridge_mode = '0';
    if ('current_bridge_card' in network) network.current_bridge_card = '';
  }
  const settings = customer?.setting;
  if (settings && typeof settings === 'object') {
    if ('network_bridge_opened' in settings) settings.network_bridge_opened = 'false';
    if ('network_current_bridge_card' in settings) settings.network_current_bridge_card = '';
  }
  const debug = shell?.player?.advanced?.adb_debug;
  if (debug && typeof debug === 'object') debug.mode = '0';
  const forward = vm?.vm?.nat?.port_forward?.adb;
  if (forward && typeof forward === 'object' && !forward.guest_ip) forward.guest_ip = '10.0.2.15';
}

async function repairConfigFiles(dir: string) {
  const files = await Promise.all(configNames.map(async name => {
    const file = path.join(dir, name);
    return readJson(file).then(config => ({ name, file, ...config, before: JSON.stringify(config.data) })).catch(() => undefined);
  }));
  repairMumuConfigs(files[0]?.data, files[1]?.data, files[2]?.data);
  const changed = files.filter(file => file && file.before !== JSON.stringify(file.data));
  if (!changed.length) return false;

  const backupDir = process.env.ANDROIDER_MUMU_BACKUP_DIR || path.join(os.homedir(), '.androider', 'mumu-config-backup');
  const backupId = `${path.basename(path.dirname(dir))}-${randomUUID()}`;
  await fs.mkdir(backupDir, { recursive: true });
  for (const item of changed) {
    if (item) await fs.writeFile(path.join(backupDir, `${backupId}-${item.name}.bak`), item.text, { flag: 'wx' });
  }
  let repaired = false;
  for (const item of changed) {
    if (!item || await fs.readFile(item.file, 'utf8').catch(() => undefined) !== item.text) continue;
    try {
      atomicWrite(item.file, JSON.stringify(item.data, null, 2) + '\n');
      repaired = true;
    } catch { /* Retry a busy or read-only config on a later detection. */ }
  }
  return repaired;
}

export async function mumuShell(manager: string, index: string, command: string) {
  return run(manager, ['sh', '--vmindex', index, '--cmd', command], 4000).catch(() => '');
}

export async function recoverMumuGuest(manager: string, index: string) {
  // MuMu's internal shell works when its network and ADB transports are down.
  await mumuShell(manager, index, [
    'if [ "$(settings get global airplane_mode_on)" = 1 ]; then cmd connectivity airplane-mode disable; fi',
    'if ! ip -4 addr show wlan0 | grep -q "inet "; then svc wifi enable; fi',
    'if [ "$(getprop init.svc.adbd)" = stopped ]; then start adbd; fi'
  ].join('; '));
}

export async function restartMumuWithRepairedConfig(manager: string, instance: MumuInstance) {
  if (!instance.configDir) return;
  const current = (await readManagerInfo(manager, instance.index))?.[instance.index];
  if (!current || !androidStarted(current) || current.is_process_started === false ||
    instance.pid !== undefined && current.pid !== instance.pid) return;
  if (!await repairConfigFiles(instance.configDir).catch(() => false)) return;
  await run(manager, ['control', '--vmindex', instance.index, 'restart'], 8000).catch(() => undefined);
}
