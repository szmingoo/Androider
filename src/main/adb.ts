import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { readMumuInstances, mumuShell, recoverMumuGuest, restartMumuWithRepairedConfig, type MumuInstance } from './mumu-ports';
import { findDevice } from '../shared/devices';
import type { Device, DeviceLogBuffer, DeviceLogSnapshot } from '../shared/types';

export function adbCommand(adbPath: string, args: string[], timeout = 12000, signal?: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => execFile(adbPath, args, { windowsHide: true, timeout, signal, maxBuffer: 30 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
    if (!error) return resolve(stdout);
    const device = args[0] === '-s' ? `（设备 ${args[1]}）` : '';
    if (signal?.aborted || error.name === 'AbortError') return reject(new Error(`ADB 操作已取消${device}。`));
    if (error.killed && error.signal) return reject(new Error(`ADB 操作超时${device}，${timeout / 1000} 秒内设备未响应，请检查设备连接后重试。`));
    reject(new Error(`ADB 操作失败${device}：${stderr || error.message}`));
  }));
}

const installErrors: Record<string, string> = {
  INSTALL_FAILED_UPDATE_INCOMPATIBLE: '新版 APK 的签名与已安装应用不一致。请选择同签名的 APK。',
  INSTALL_FAILED_VERSION_DOWNGRADE: '所选 APK 的版本低于已安装版本。请选择更新的 APK。',
  INSTALL_FAILED_INSUFFICIENT_STORAGE: '实例存储空间不足。请清理空间后重试。',
  INSTALL_FAILED_OLDER_SDK: '实例的 Android 版本低于该 APK 的最低要求。',
  INSTALL_FAILED_MISSING_SPLIT: '所选 APK 缺少安装所需的拆分包。请选择完整 APK。'
};

export class ApkInstallError extends Error {
  constructor(message: string, readonly rejectedByAndroid: boolean) {
    super(message);
  }
}

async function applyPackageCommand(adbPath: string, args: string[], timeout: number) {
  const output = await adbCommand(adbPath, args, timeout);
  if (!/^Success\s*$/m.test(output)) throw new Error(output.trim() || 'Android 未返回操作成功的结果。');
}

export async function installApk(adbPath: string, deviceId: string, file: string, name: string) {
  try { await applyPackageCommand(adbPath, ['-s', deviceId, 'install', '-r', file], 180000); }
  catch (error) {
    const detail = (error instanceof Error ? error.message : String(error)).replaceAll(file, name);
    const code = detail.match(/\bINSTALL_(?:FAILED|PARSE_FAILED)_[A-Z0-9_]+\b/)?.[0];
    const message = code && installErrors[code] ? installErrors[code] : `安装或升级失败。${detail.trim().slice(0, 600)}`;
    throw new ApkInstallError(message, Boolean(code));
  }
}

export async function uninstallApk(adbPath: string, deviceId: string, packageName: string) {
  try { await applyPackageCommand(adbPath, ['-s', deviceId, 'uninstall', packageName], 60000); }
  catch (error) { throw new Error(`卸载失败。${(error instanceof Error ? error.message : String(error)).trim().slice(0, 600)}`); }
}

const bootIdFile = '/proc/sys/kernel/random/boot_id';
const parseBootId = (output: string) => output.trim().match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i)?.[0].toLowerCase();
export const isLocalAdbTransport = (id: string) => /^(?:(?:127\.0\.0\.1|localhost|\[::1\]):\d+|emulator-\d+)$/.test(id);

async function probeDevices(adbPath: string, verify = false) {
  const output = await adbCommand(adbPath, ['devices', '-l']);
  const devices = output.split(/\r?\n/).flatMap(line => {
    const match = line.match(/^(\S+)\s+(device|offline|unauthorized)\b(.*)$/);
    if (!match) return [];
    const [, id, state, description] = match;
    return [{ id, state, label: description.match(/model:(\S+)/)?.[1]?.replace(/_/g, ' ') || 'Android 设备' } satisfies Device];
  });
  return Promise.all(devices.map(async device => {
    if (device.state !== 'device') return { device };
    const probe = verify && isLocalAdbTransport(device.id);
    try {
      // Aliases share a boot ID, including aliases of a cloned instance.
      const bootId = parseBootId(await adbCommand(adbPath, ['-s', device.id, 'shell', 'cat', bootIdFile], 3000));
      if (bootId || !probe) return { device, bootId };
    } catch { if (!probe) return { device }; }
    // A disconnected MuMu transport can still appear as "device" in adb devices.
    const reply = await adbCommand(adbPath, ['-s', device.id, 'shell', 'echo', 'androider-ready'], 1500).catch(() => '');
    return { device: reply.trim() === 'androider-ready' ? device : { ...device, state: 'offline' } };
  }));
}

type ProbedDevice = Awaited<ReturnType<typeof probeDevices>>[number];

let fallbackAdbServer: { adbPath: string; port: number } | undefined;

function availableLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = createServer();
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', () => {
      const address = socket.address();
      socket.close(error => {
        if (error || !address || typeof address === 'string') reject(error || new Error('无法分配本机 ADB 端口。'));
        else resolve(address.port);
      });
    });
  });
}

export function stopFallbackAdbServer() {
  if (!fallbackAdbServer) return;
  const { adbPath, port } = fallbackAdbServer;
  fallbackAdbServer = undefined;
  return adbCommand(adbPath, ['-P', String(port), 'kill-server'], 2500).catch(() => undefined);
}

async function initialSnapshot(adbPath: string) {
  try { return await probeDevices(adbPath, true); }
  catch {
    try {
      await adbCommand(adbPath, ['start-server'], 4000);
      return await probeDevices(adbPath, true);
    } catch { /* Start on an independent loopback port if the default socket is unusable. */ }
  }

  const settings = ['ADB_SERVER_SOCKET', 'ANDROID_ADB_SERVER_PORT', 'ANDROID_ADB_SERVER_HOST'];
  const previous = settings.map(name => process.env[name]);
  try {
    const port = await availableLocalPort();
    await adbCommand(adbPath, ['-P', String(port), 'start-server'], 5000);
    fallbackAdbServer = { adbPath, port };
    await adbCommand(adbPath, ['-P', String(port), 'devices', '-l'], 4000);
    // ADB, independent workers, Midscene and Kea2 must all use the same server.
    process.env.ADB_SERVER_SOCKET = `tcp:${port}`;
    process.env.ANDROID_ADB_SERVER_PORT = String(port);
    process.env.ANDROID_ADB_SERVER_HOST = '127.0.0.1';
    return await probeDevices(adbPath, true);
  } catch {
    await stopFallbackAdbServer();
    settings.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
    throw new Error('无法启动本机 ADB 服务。请检查内置 ADB 是否被系统拦截。');
  }
}

function groupDevices(snapshot: ProbedDevice[]): Device[] {
  const groups = new Map<string, Device[]>();
  for (const { device, bootId } of snapshot) {
    const identity = bootId ? `boot:${bootId}` : `connection:${device.id}`;
    const group = groups.get(identity) || [];
    group.push(device); groups.set(identity, group);
  }
  return Array.from(groups.values(), group => {
    // An instance may expose several ADB connections at once; keep the online one
    // as the card identity so a running instance is never hidden behind an offline alias.
    group.sort((a, b) => Number(b.state === 'device') - Number(a.state === 'device') || connectionPriority(a.id) - connectionPriority(b.id) || a.id.localeCompare(b.id, 'en', { numeric: true }));
    const [primary, ...aliases] = group;
    const onlineAliases = aliases.filter(device => device.state === 'device');
    return aliases.length ? { ...primary, aliases: onlineAliases.map(device => device.id) } : primary;
  });
}

export async function listDevices(adbPath: string): Promise<Device[]> {
  return groupDevices(await probeDevices(adbPath));
}

export function onlineDevices(devices: Device[]): Device[] {
  return devices.filter(device => device.state === 'device');
}

function connectionPriority(id: string): number {
  const port = id.match(/^(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)$/)?.[1];
  return port && Number(port) >= 16384 && (Number(port) - 16384) % 32 === 0 ? 0 : /^emulator-\d+$/.test(id) ? 1 : 2;
}
async function connectAddresses(adbPath: string, addresses: string[], snapshot: ProbedDevice[]) {
  const devices = snapshot.map(item => item.device);
  const pending = [...new Set(addresses)].flatMap(address => {
    const device = findDevice(devices, address);
    return !device || device.state === 'offline' ? [{ address, device }] : [];
  });
  if (!pending.length) return snapshot;
  await mapLimit(pending, 8, async ({ address, device }) => {
    if (device) await adbCommand(adbPath, ['disconnect', device.id], 2500).catch(() => undefined);
    await adbCommand(adbPath, ['connect', address], 2500).catch(() => undefined);
  });
  return probeDevices(adbPath, true);
}

async function unreachableInstances(manager: string, instances: MumuInstance[], snapshot: ProbedDevice[]) {
  const devices = snapshot.map(item => item.device);
  const responsiveBootIds = new Set(snapshot.flatMap(item => item.bootId ? [item.bootId] : []));
  const missing = await Promise.all(instances.map(async instance => {
    if (instance.addresses.some(address => {
      const device = findDevice(devices, address);
      return device?.state === 'device' || device?.state === 'unauthorized';
    })) return;
    if (responsiveBootIds.size) {
      const bootId = parseBootId(await mumuShell(manager, instance.index, `cat ${bootIdFile}`));
      if (bootId && responsiveBootIds.has(bootId)) return;
    }
    return instance;
  }));
  return missing.filter(instance => instance !== undefined);
}

const activeDiscovery = new Map<string, Promise<Device[]>>();
const lastRecovery = new Map<string, { pid?: number; time: number }>();

async function scanDevices(adbPath: string, manualAddress?: string) {
  const [mumu, initial] = await Promise.all([readMumuInstances(), initialSnapshot(adbPath)]);
  const addresses = manualAddress ? [manualAddress.replace(/^localhost:/, '127.0.0.1:'), ...mumu.addresses] : mumu.addresses;
  let snapshot = await connectAddresses(adbPath, addresses, initial);
  const { manager } = mumu;
  if (manager) {
    const initialDevices = snapshot.map(item => item.device);
    const recoveryKey = (instance: MumuInstance) => `${manager}:${instance.index}`;
    const candidates = mumu.instances.filter(instance => {
      const key = recoveryKey(instance);
      if (instance.addresses.some(address => findDevice(initialDevices, address)?.state === 'device')) {
        lastRecovery.delete(key);
        return false;
      }
      const previous = lastRecovery.get(key);
      return instance.state === 'running' && (!previous || previous.pid !== instance.pid || Date.now() - previous.time >= 30000);
    });
    const missing = await unreachableInstances(manager, candidates, snapshot);
    if (missing.length) {
      await Promise.all(missing.map(async instance => {
        lastRecovery.set(recoveryKey(instance), { pid: instance.pid, time: Date.now() });
        await recoverMumuGuest(manager, instance.index);
      }));
      snapshot = await connectAddresses(adbPath, addresses, await probeDevices(adbPath, true));
      const stillMissing = await unreachableInstances(manager, missing, snapshot);
      for (const instance of missing) if (!stillMissing.includes(instance)) lastRecovery.delete(recoveryKey(instance));
      await Promise.all(stillMissing.map(instance => restartMumuWithRepairedConfig(manager, instance)));
    }
  }
  return groupDevices(snapshot).filter(device => device.state === 'device' ||
    device.state === 'unauthorized' && addresses.some(address => findDevice([device], address)));
}

export function discoverDevices(adbPath: string, manualAddress?: string): Promise<Device[]> {
  const pending = activeDiscovery.get(adbPath);
  if (pending) {
    if (!manualAddress) return pending;
    return pending.catch(() => []).then(devices => findDevice(devices, manualAddress) ? devices : discoverDevices(adbPath, manualAddress));
  }
  const discovery = scanDevices(adbPath, manualAddress).finally(() => activeDiscovery.delete(adbPath));
  activeDiscovery.set(adbPath, discovery);
  return discovery;
}

async function mapLimit<T>(items: T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) await run(items[index++]);
  }));
}
export function validateAddress(address: string) {
  const match = /^(localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})$/.exec(address);
  if (!match) throw new Error('请输入本机 MuMu 的 ADB 地址，例如 127.0.0.1:16384。');
  const port = Number(match[2]);
  if (port < 1 || port > 65535) throw new Error('ADB 端口无效。');
  return `${match[1]}:${port}`;
}
export type ActiveDisplay = { index: number; token: string };

// MuMu 的多开会为实例分配额外 display，应用可能不在默认 display 0 上。
export function parseFocusedDisplay(windowDump: string): number | undefined {
  let focus = '';
  for (const line of windowDump.split(/\r?\n/)) {
    const focused = /^\s*mCurrentFocus=(.*)$/.exec(line);
    if (focused) { focus = focused[1].trim(); continue; }
    const display = /^\s*displayId=(\d+)\s*$/.exec(line);
    if (!display) continue;
    const index = Number(display[1]);
    const app = focus && focus !== 'null' && !/(?:lawnchair|systemui|keyguard|launcher)/i.test(focus);
    focus = '';
    if (app) return index;
  }
  return undefined;
}

// 按包名定位应用窗口所在 display。MuMu 多开时应用常不在 display 0，
// 而 mCurrentFocus 可能为空，imeInputTarget 行仍会把包名与 display 绑定。
// includeZero=true 时 display 0 也返回（0 表示应用就在默认屏，无需 -d）。
export function parsePackageDisplay(windowDump: string, packageName: string, includeZero = false): number | undefined {
  if (!packageName || !/^[\w.]+$/.test(packageName)) return undefined;
  const escaped = packageName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const windowRef = new RegExp(`Window\\{[^}]*\\b${escaped}/[^}]*\\}`);
  const valid = (index: number) => Number.isInteger(index) && (includeZero ? index >= 0 : index > 0);
  // 首选 imeInputTarget/imeControlTarget：一行内同时给出 display 号与窗口包名。
  const ime = new RegExp(`ime(?:Input|Control)Target\\s+in\\s+display#\\s+(\\d+)\\s+${windowRef.source}`, 'g');
  for (const match of windowDump.matchAll(ime)) {
    const index = Number(match[1]);
    if (valid(index)) return index;
  }
  // 回退：按 display 段落扫描，段落内出现目标包名的窗口即取该段 display 号。
  let index: number | undefined;
  for (const line of windowDump.split(/\r?\n/)) {
    const heading = /^\s*displayId=(\d+)\s*$/.exec(line);
    if (heading) { index = Number(heading[1]); continue; }
    if (index !== undefined && valid(index) && windowRef.test(line)) return index;
  }
  return undefined;
}

export function parseDisplayTokens(displayDump: string): Map<number, string> {
  const tokens = new Map<number, string>();
  for (const match of displayDump.matchAll(/displayId=(\d+),\s*uniqueId='local:(\d+)'/g)) tokens.set(Number(match[1]), match[2]);
  for (const match of displayDump.matchAll(/mDisplayId=(\d+)[\s\S]{0,300}?\(local:(\d+)\)/g)) {
    if (!tokens.has(Number(match[1]))) tokens.set(Number(match[1]), match[2]);
  }
  return tokens;
}

export async function activeDisplay(adbPath: string, deviceId: string): Promise<ActiveDisplay | undefined> {
  try {
    const [windows, displays] = await Promise.all([
      adbCommand(adbPath, ['-s', deviceId, 'shell', 'dumpsys', 'window'], 6000),
      adbCommand(adbPath, ['-s', deviceId, 'shell', 'dumpsys', 'display'], 6000)
    ]);
    const index = parseFocusedDisplay(windows);
    if (index === undefined || index === 0) return undefined;
    const token = parseDisplayTokens(displays).get(index);
    return token ? { index, token } : undefined;
  } catch { return undefined; }
}

// 探测目标应用所在 display 序号（供 input -d 使用）。返回 undefined 表示回退到默认屏。
export async function packageDisplay(adbPath: string, deviceId: string, packageName: string, includeZero = false): Promise<number | undefined> {
  try {
    const windows = await adbCommand(adbPath, ['-s', deviceId, 'shell', 'dumpsys', 'window'], 6000);
    return parsePackageDisplay(windows, packageName, includeZero);
  } catch { return undefined; }
}

// 从 dumpsys display 取 logical display 对应的物理 ID：MuMu 的 screencap -d 只认物理 ID。
export async function physicalDisplayToken(adbPath: string, deviceId: string, displayIndex: number): Promise<string | undefined> {
  try {
    const dump = await adbCommand(adbPath, ['-s', deviceId, 'shell', 'dumpsys', 'display'], 6000);
    return parseDisplayTokens(dump).get(displayIndex);
  } catch { return undefined; }
}

// 用系统启动器 Activity 打开应用。与 agent.launch 一样传包名，但先启动可让我们
// 在 Midscene 创建 Agent 前探测应用实际落在哪个 display（MuMu 多开时通常不是 display 0）。
export async function launchAndroidApp(adbPath: string, deviceId: string, packageName: string): Promise<void> {
  if (!packageName || packageName.length > 255 || !/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(packageName)) throw new Error('应用包名无效。');
  let component: string | undefined;
  try {
    const resolved = await adbCommand(adbPath, ['-s', deviceId, 'shell', 'cmd', 'package', 'resolve-activity', '--brief', packageName]);
    component = resolved.split(/\r?\n/).map(line => line.trim())
      .find(line => /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*\/[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(line));
  } catch { /* 旧设备不支持 resolve-activity 时回退到 monkey。 */ }
  if (component) await adbCommand(adbPath, ['-s', deviceId, 'shell', 'am', 'start', '-n', component]);
  else await adbCommand(adbPath, ['-s', deviceId, 'shell', 'monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1']);
}

export function screenshotArgs(deviceId: string, displayToken?: string): string[] {
  // Keep exec-out's binary stream and discard the multi-display warning in the guest.
  const target = displayToken && /^\d+$/.test(displayToken) ? `screencap -p -d ${displayToken} 2>/dev/null` : 'screencap -p 2>/dev/null';
  return ['-s', deviceId, 'exec-out', target];
}

export function screenshot(adbPath: string, deviceId: string, displayToken?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => execFile(adbPath, screenshotArgs(deviceId, displayToken), { windowsHide: true, timeout: 15000, encoding: 'buffer', maxBuffer: 30 * 1024 * 1024 }, (error, stdout) => {
    if (error) return reject(new Error(`截图失败：${error.message}`));
    if (stdout.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') return reject(new Error('设备未返回有效截图。'));
    resolve(stdout);
  }));
}

export async function readDeviceLogs(adbPath: string, deviceId: string, buffer: DeviceLogBuffer): Promise<DeviceLogSnapshot> {
  if (!['recent', 'crash'].includes(buffer)) throw new Error('日志类型无效。');
  const buffers = buffer === 'crash' ? ['crash'] : ['main', 'system', 'crash'];
  const output = await adbCommand(adbPath, ['-s', deviceId, 'logcat', ...buffers.flatMap(name => ['-b', name]), '-v', 'threadtime', '-d', '-t', '1000'], 8000);
  const truncated = output.length > 500000;
  const text = truncated ? output.slice(-500000).replace(/^[^\n]*\n/, '') : output;
  return { deviceId, buffer, text, capturedAt: new Date().toISOString(), truncated };
}
