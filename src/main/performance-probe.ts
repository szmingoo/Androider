import { adbCommand } from './adb';
import type { InstalledApplication, PerformancePoint } from '../shared/types';

export interface ProcessCpu { pid: number; startTicks: number; ticks: number }
export interface PerformanceReading { at: number; totalTicks: number; totalMemoryKb: number; pssKb: number; rssKb?: number; ussKb?: number; memoryProcessIds?: number[]; processes: ProcessCpu[]; incomplete?: boolean; processCount?: number }
type AppMemory = { pid: number; pssKb: number; rssKb?: number; ussKb?: number };

export function validatePackageName(packageName: string) {
  if (typeof packageName !== 'string' || packageName.length > 255 || !/^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/.test(packageName)) throw new Error('应用包名无效。');
  return packageName;
}

export async function installedApplications(adbPath: string, deviceId: string, thirdPartyOnly = false): Promise<InstalledApplication[]> {
  const args = ['-s', deviceId, 'shell', 'pm', 'list', 'packages'];
  if (thirdPartyOnly) args.push('-3');
  const output = await adbCommand(adbPath, args);
  if (/Exception|Error:|Permission denied/i.test(output)) throw new Error('无法读取已安装应用，请检查实例连接。');
  const packages = [...output.matchAll(/^package:([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)\s*$/gm)].map(match => match[1]);
  if (!packages.length && (!thirdPartyOnly || output.trim())) throw new Error('实例未返回已安装应用。');
  return [...new Set(packages)].sort().map(packageName => ({ packageName }));
}

export function parseSystemCounters(output: string) {
  const fields = output.match(/^cpu\s+([\d\s]+)$/m)?.[1].trim().split(/\s+/).map(Number);
  const totalMemoryKb = Number(output.match(/^MemTotal:\s+(\d+)\s+kB/m)?.[1]);
  if (!fields || fields.length < 4 || fields.some(value => !Number.isFinite(value)) || !totalMemoryKb) throw new Error('无法读取实例 CPU 或总内存信息。');
  // guest/guest_nice are already included in user/nice. Do not count them twice.
  return { totalTicks: fields.slice(0, 8).reduce((sum, value) => sum + value, 0), totalMemoryKb };
}

export function parseProcessCpu(output: string): ProcessCpu {
  const end = output.lastIndexOf(')');
  const pid = Number(output.match(/^(\d+)\s+\(/)?.[1]);
  const fields = output.slice(end + 1).trim().split(/\s+/);
  const user = Number(fields[11]), system = Number(fields[12]), startTicks = Number(fields[19]);
  if (!pid || end < 0 || fields.length < 20 || [user, system, startTicks].some(value => !Number.isFinite(value) || value < 0)) throw new Error('无法解析应用进程 CPU 数据。');
  return { pid, startTicks, ticks: user + system };
}

export function parseAppMemory(output: string): AppMemory[] {
  if (/No process found for:/i.test(output)) return [];
  const blocks = [...output.matchAll(/\*\* MEMINFO in pid (\d+) \[[^\]]+\] \*\*([\s\S]*?)(?=\*\* MEMINFO in pid |$)/g)];
  if (!blocks.length) throw new Error('无法读取应用内存数据，实例可能不支持此采集方式。');
  return blocks.map(match => {
    const value = match[2].match(/TOTAL PSS:\s*([\d,]+)/)?.[1] || match[2].match(/^\s*TOTAL\s+(\d+)/m)?.[1];
    const pssKb = Number(value?.replace(/,/g, ''));
    if (!Number.isFinite(pssKb) || pssKb < 0) throw new Error('无法解析应用 PSS 内存数据。');
    const rss = match[2].match(/TOTAL RSS:\s*([\d,]+)/)?.[1];
    const privateParts = /Private\s+Private[\s\S]*?Dirty\s+Clean/.test(match[2]) ? match[2].match(/^\s*TOTAL\s+[\d,]+\s+([\d,]+)\s+([\d,]+)/m) : undefined;
    return { pid: Number(match[1]), pssKb, ...(rss ? { rssKb: Number(rss.replace(/,/g, '')) } : {}),
      ...(privateParts ? { ussKb: Number(privateParts[1].replace(/,/g, '')) + Number(privateParts[2].replace(/,/g, '')) } : {}) };
  });
}

export function sumAppMemory(processes: AppMemory[]) {
  const total = (key: 'rssKb' | 'ussKb') => processes.length && processes.every(process => process[key] !== undefined) ? processes.reduce((sum, process) => sum + process[key]!, 0) : undefined;
  return { pssKb: processes.reduce((sum, process) => sum + process.pssKb, 0), rssKb: total('rssKb'), ussKb: total('ussKb') };
}

export async function readPerformance(adbPath: string, deviceId: string, packageName: string, signal?: AbortSignal, detailed = false): Promise<PerformanceReading> {
  const call = (args: string[]) => adbCommand(adbPath, ['-s', deviceId, 'shell', ...args], 10000, signal);
  const [system, processes] = await Promise.all([
    call(['cat', '/proc/stat', '/proc/meminfo']),
    readAppMemory(adbPath, deviceId, packageName, signal, detailed)
  ]);
  const counters = parseSystemCounters(system);
  const stats = await Promise.all(processes.map(async process => {
    try { return parseProcessCpu(await call(['cat', `/proc/${process.pid}/stat`])); }
    catch (error: any) {
      if (/No such file|No such process/i.test(error.message)) return undefined;
      throw error;
    }
  }));
  const memory = sumAppMemory(processes);
  return { ...counters, at: Date.now(), pssKb: memory.pssKb, ...(memory.rssKb === undefined ? {} : { rssKb: memory.rssKb }),
    ...(memory.ussKb === undefined ? {} : { ussKb: memory.ussKb }), ...(detailed ? { memoryProcessIds: processes.map(process => process.pid).sort((a, b) => a - b) } : {}),
    processes: stats.filter(Boolean) as ProcessCpu[], incomplete: stats.some(stat => !stat), processCount: processes.length };
}

export async function readAppMemory(adbPath: string, deviceId: string, packageName: string, signal?: AbortSignal, detailed = false) {
  validatePackageName(packageName);
  return parseAppMemory(await adbCommand(adbPath, ['-s', deviceId, 'shell', 'dumpsys', 'meminfo', ...(detailed ? [] : ['-s']), packageName], 10000, signal));
}

export function performancePoint(current: PerformanceReading, previous: PerformanceReading | undefined, startedAt: number): PerformancePoint {
  let cpuPercent: number | null = current.processes.length || current.incomplete ? null : 0;
  if (previous && !current.incomplete && !previous.incomplete && current.processes.length && current.processes.length === previous.processes.length && current.totalTicks > previous.totalTicks) {
    const old = new Map(previous.processes.map(process => [process.pid, process]));
    if (current.processes.every(process => old.get(process.pid)?.startTicks === process.startTicks && process.ticks >= old.get(process.pid)!.ticks)) {
      const delta = current.processes.reduce((sum, process) => sum + process.ticks - old.get(process.pid)!.ticks, 0);
      cpuPercent = Math.min(100, Math.max(0, delta / (current.totalTicks - previous.totalTicks) * 100));
    }
  }
  return { at: current.at, elapsedMs: Math.max(0, current.at - startedAt), cpuPercent, memoryPercent: current.pssKb / current.totalMemoryKb * 100, memoryPssMb: current.pssKb / 1024,
    ...(current.rssKb === undefined ? {} : { memoryRssMb: current.rssKb / 1024 }), ...(current.ussKb === undefined ? {} : { memoryUssMb: current.ussKb / 1024 }),
    ...(current.memoryProcessIds ? { memoryProcessIds: current.memoryProcessIds } : {}), processCount: current.processCount ?? current.processes.length };
}
