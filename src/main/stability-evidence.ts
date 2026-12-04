import { adbCommand } from './adb';
import type { StabilityLoopEvent } from '../shared/stability-loop';

export function parseStabilityEvents(output: string, packageName: string, since: number): StabilityLoopEvent[] {
  return output.split(/\r?\n/).flatMap(line => {
    const match = line.match(/^\s*(\d+\.\d+)\s+\d+\s+\d+\s+\w\s+(am_(?:crash|anr|kill|proc_died|proc_start))\s*:\s*\[([^\]]*)\]/);
    if (!match) return [];
    const at = Math.round(Number(match[1]) * 1000);
    const tag = match[2];
    const fields = match[3].split(',');
    const process = fields[tag === 'am_proc_start' ? 3 : 2]?.trim();
    const pid = Number(fields[1]);
    if (at < since || !(process === packageName || process?.startsWith(`${packageName}:`)) || !pid) return [];
    const text = match[3].slice(0, 700);
    const kind = tag === 'am_anr' ? 'anr' : tag === 'am_proc_start' ? 'start'
      : /OutOfMemoryError|low memory|\blmkd?\b/i.test(text) ? 'oom' : tag === 'am_crash' ? 'crash' : 'exit';
    return [{ at, pid, process, kind, text: `${tag} [${text}]` }];
  });
}

export function readLoopEvents(adbPath: string, deviceId: string, signal: AbortSignal) {
  return adbCommand(adbPath, ['-s', deviceId, 'logcat', '-b', 'events', '-v', 'epoch', '-d', '-t', '4000', '-s',
    'am_proc_start', 'am_proc_died', 'am_anr', 'am_kill', 'am_crash'], 8000, signal);
}

export type RenderCounters = Map<string, { frames: number; janky: number; frozenFrames: number[]; lastFrame: number }>;

export function parseRendering(output: string): RenderCounters {
  const counters: RenderCounters = new Map();
  for (const block of output.split(/\*\* Graphics info for pid /).slice(1)) {
    const pid = block.match(/^\d+/)?.[0];
    const start = block.match(/^Stats since:\s*(\d+)ns/m)?.[1];
    const frames = block.match(/^Total frames rendered:\s*(\d+)/m)?.[1];
    const janky = block.match(/^Janky frames:\s*(\d+)/m)?.[1];
    if (!pid || !start || frames === undefined || janky === undefined) continue;
    let intended = -1, completed = -1, lastFrame = 0;
    const frozen = new Set<number>();
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('Flags,')) {
        const columns = line.split(',');
        intended = columns.indexOf('IntendedVsync');
        completed = columns.indexOf('FrameCompleted');
      } else if (line.startsWith('0,') && intended !== -1 && completed !== -1) {
        const values = line.split(',');
        const begin = Number(values[intended]), end = Number(values[completed]);
        if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end) || begin <= 0 || end < begin) continue;
        lastFrame = Math.max(lastFrame, begin);
        if (end - begin > 700_000_000) frozen.add(begin);
      }
    }
    counters.set(`${pid}:${start}`, { frames: Number(frames), janky: Number(janky), frozenFrames: [...frozen], lastFrame });
  }
  return counters;
}

export function renderingDelta(before: RenderCounters, after: RenderCounters) {
  if (!after.size) return;
  const output = { frames: 0, janky: 0, frozen: 0 };
  for (const [key, current] of after) {
    const prior = before.get(key);
    const frames = Math.max(0, current.frames - (prior?.frames ?? 0));
    output.frames += frames;
    output.janky += Math.min(frames, Math.max(0, current.janky - (prior?.janky ?? 0)));
    output.frozen += current.frozenFrames.filter(frame => frame > (prior?.lastFrame ?? 0)).length;
  }
  return output;
}

export async function readLoopResources(adbPath: string, deviceId: string, packageName: string, pids: number[], signal: AbortSignal) {
  const shell = (...args: string[]) => adbCommand(adbPath, ['-s', deviceId, 'shell', ...args], 5000, signal).catch(() => '');
  const [threads, storage] = await Promise.all([shell('ps', '-A', '-T', '-o', 'PID'), shell('run-as', packageName, 'du', '-sk', 'cache', 'files/logs')]);
  const selected = new Set(pids);
  const threadCount = threads ? threads.split(/\r?\n/).filter(line => selected.has(Number(line.trim()))).length : undefined;
  const size = (directory: string) => [...storage.matchAll(/^(\d+)\s+(\S+)\s*$/gm)].find(match => match[2] === directory)?.[1];
  const cache = size('cache'), logs = size('files/logs');
  return { threads: threadCount || undefined, cacheKb: cache === undefined ? undefined : Number(cache), logKb: logs === undefined ? undefined : Number(logs) };
}
