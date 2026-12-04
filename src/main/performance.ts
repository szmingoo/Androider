import { atomicWrite } from './atomic-write';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readPerformance, performancePoint, validatePackageName, type PerformanceReading } from './performance-probe';
import type { Device, PerformancePoint, PerformanceSession, PerformanceState, PerformanceSummary, PerformanceUpdate } from '../shared/types';

const validId = (id: string) => /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id);
type Active = { summary: PerformanceSummary; controller: AbortController; timer?: ReturnType<typeof setTimeout>; previous?: PerformanceReading };

export class PerformanceMonitor {
  private directory: string;
  private summaries = new Map<string, PerformanceSummary>();
  private active?: Active;

  constructor(dataPath: string, private adbPath: string, private notify: (update: PerformanceUpdate) => void, private probe = readPerformance, private intervalMs = 2000, private keepSampling = false) {
    this.directory = path.join(dataPath, 'performance');
    fs.mkdirSync(this.directory, { recursive: true });
    for (const file of fs.readdirSync(this.directory)) {
      if (!file.endsWith('.json') || !validId(file.slice(0, -5))) continue;
      try {
        const summary: PerformanceSummary = JSON.parse(fs.readFileSync(path.join(this.directory, file), 'utf8'));
        if (summary.id !== file.slice(0, -5) || !summary.packageName || !summary.startedAt) continue;
        if (summary.status === 'running') {
          const samples = this.points(summary.id);
          summary.sampleCount = 0; summary.peakCpuPercent = null; summary.peakMemoryPercent = null; summary.peakMemoryPssMb = null;
          for (const sample of samples) this.count(summary, sample);
          summary.status = 'interrupted'; summary.stoppedAt = summary.lastSample ? new Date(summary.lastSample.at).toISOString() : summary.startedAt;
          summary.error = '上次监控因程序退出而中断，已恢复采集到的曲线。';
          this.save(summary);
        }
        this.summaries.set(summary.id, summary);
      } catch { /* An unreadable record must not prevent other history from opening. */ }
    }
  }

  state(): PerformanceState {
    return structuredClone({ activeId: this.active?.summary.id, sessions: [...this.summaries.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)) });
  }

  read(id: string): PerformanceSession {
    const summary = this.summaries.get(id);
    if (!validId(id) || !summary) throw new Error('性能监控记录不存在。');
    return { ...structuredClone(summary), samples: this.points(id) };
  }

  start(device: Device, packageName: string): PerformanceSession {
    if (this.active) throw new Error('已有性能监控正在采集，请先点击结束监控。');
    validatePackageName(packageName);
    const summary: PerformanceSummary = {
      id: randomUUID(), deviceId: device.id, deviceLabel: device.label, packageName, status: 'running', startedAt: new Date().toISOString(),
      intervalMs: this.intervalMs, sampleCount: 0, peakCpuPercent: null, peakMemoryPercent: null, peakMemoryPssMb: null
    };
    this.save(summary);
    fs.writeFileSync(this.file(summary.id, 'jsonl'), '', 'utf8');
    const active: Active = { summary, controller: new AbortController() };
    this.active = active; this.summaries.set(summary.id, summary);
    this.notify({ session: structuredClone(summary) });
    active.timer = setTimeout(() => void this.sample(active), 0);
    return { ...structuredClone(summary), samples: [] };
  }

  stop(id: string): PerformanceSession {
    if (!validId(id) || !this.summaries.has(id)) throw new Error('性能监控记录不存在。');
    if (this.active?.summary.id === id) this.finish(this.active, 'completed');
    else if (this.summaries.get(id)?.status === 'running') throw new Error('此记录不属于当前监控。');
    return this.read(id);
  }

  stopActive() { if (this.active) this.finish(this.active, 'completed'); }

  private file(id: string, extension: string) { return path.join(this.directory, `${id}.${extension}`); }
  private save(summary: PerformanceSummary) {
    const file = this.file(summary.id, 'json');
    atomicWrite(file, JSON.stringify(summary));
  }
  private points(id: string): PerformancePoint[] {
    const file = this.file(id, 'jsonl');
    if (!fs.existsSync(file)) return [];
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const samples: PerformancePoint[] = [];
    for (const [index, line] of lines.entries()) {
      try {
        const point: PerformancePoint = JSON.parse(line);
        if (!Number.isFinite(point.at) || !Number.isFinite(point.elapsedMs) || !Number.isFinite(point.memoryPssMb) || !Number.isFinite(point.memoryPercent) || (point.cpuPercent !== null && !Number.isFinite(point.cpuPercent))) throw new Error('无效采样');
        samples.push(point);
      } catch { if (index !== lines.length - 1) throw new Error('性能采样文件损坏。'); }
    }
    return samples;
  }
  private count(summary: PerformanceSummary, point: PerformancePoint) {
    summary.sampleCount++; summary.lastSample = point;
    if (point.cpuPercent !== null) summary.peakCpuPercent = Math.max(summary.peakCpuPercent ?? 0, point.cpuPercent);
    summary.peakMemoryPercent = Math.max(summary.peakMemoryPercent ?? 0, point.memoryPercent);
    summary.peakMemoryPssMb = Math.max(summary.peakMemoryPssMb ?? 0, point.memoryPssMb);
  }
  private async sample(active: Active) {
    const started = performance.now();
    try {
      const reading = await this.probe(this.adbPath, active.summary.deviceId, active.summary.packageName, active.controller.signal);
      if (this.active !== active) return;
      const point = performancePoint(reading, active.previous, Date.parse(active.summary.startedAt));
      // Only samples collected after Start and before Stop belong to this record.
      fs.appendFileSync(this.file(active.summary.id, 'jsonl'), JSON.stringify(point) + '\n', 'utf8');
      active.previous = reading; this.count(active.summary, point);
      delete active.summary.error;
      this.notify({ session: structuredClone(active.summary), sample: point });
      active.timer = setTimeout(() => void this.sample(active), Math.max(0, this.intervalMs - (performance.now() - started)));
    } catch (error: any) {
      if (this.active !== active) return;
      if (!this.keepSampling) { this.finish(active, 'failed', String(error?.message || error)); return; }
      active.previous = undefined;
      active.summary.error = String(error?.message || error);
      active.summary.sampleFailures = (active.summary.sampleFailures ?? 0) + 1;
      this.notify({ session: structuredClone(active.summary) });
      active.timer = setTimeout(() => void this.sample(active), this.intervalMs);
    }
  }
  private finish(active: Active, status: PerformanceSummary['status'], error?: string) {
    clearTimeout(active.timer); active.controller.abort(); this.active = undefined;
    active.summary.status = status; active.summary.stoppedAt = new Date().toISOString();
    if (error) active.summary.error = error; else delete active.summary.error;
    try { this.save(active.summary); }
    catch (cause: any) { active.summary.status = 'failed'; active.summary.error = `保存监控记录失败：${cause.message}`; }
    this.notify({ session: structuredClone(active.summary) });
  }
}
