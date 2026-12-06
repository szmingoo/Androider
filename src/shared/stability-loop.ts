import type { FigmaCoverageProgress, PerformancePoint, StabilityOptions, StabilitySummary } from './types';

export interface StabilityLoopInput {
  mode: 'script' | 'kea2';
  scriptId?: string;
  deviceId: string;
  packageName: string;
  stopBy: 'rounds' | 'time';
  rounds?: number;
  settleSeconds: number;
  maxMinutes?: number;
  kea2?: Pick<StabilityOptions, 'throttleMs' | 'maxEvents' | 'figmaLink' | 'login'>;
  successText?: string;
  timing?: { from: number; to: number; purpose: 'response' | 'recovery' };
}

export interface StabilityLoopEvent {
  at: number;
  kind: 'crash' | 'anr' | 'oom' | 'exit' | 'start';
  pid: number;
  process: string;
  text: string;
}

export interface StabilityLoopRound {
  index: number;
  durationMs: number;
  status: 'passed' | 'failed' | 'cancelled';
  message: string;
  pssMb?: number;
  rssMb?: number;
  ussMb?: number;
  pids?: number[];
  sampleError?: string;
  timingMs?: number;
  failedStep?: string;
  screenshot?: boolean;
  log?: boolean;
  threads?: number;
  cacheKb?: number;
  logKb?: number;
  exploration?: {
    events: number; crashes: number; anrs: number; ruleFailures: number;
    ruleName?: string; loginStatus?: string; endReason?: StabilitySummary['endReason']; figmaCoverage?: FigmaCoverageProgress;
  };
  issueScreenshots?: { name: string; summary: string }[];
}

export interface StabilityLoopRecord extends Omit<StabilityLoopInput, 'kea2'> {
  id: string;
  scriptName: string;
  deviceLabel: string;
  revision?: string;
  performanceId?: string;
  events?: StabilityLoopEvent[];
  eventsError?: string;
  rendering?: { frames: number; janky: number; frozen?: number };
  renderingSamples?: StabilityRenderingSample[];
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'completed' | 'failed' | 'stopped';
  currentRound?: number;
  message: string;
  results: StabilityLoopRound[];
  // 录制脚本首轮的 Midscene 报告（保存在循环目录内），或 Kea2 探索对应的稳定性会话。
  midsceneReport?: string;
  kea2SessionId?: string;
  nativeReportReady?: boolean;
}

export interface StabilityLoopEvidence {
  screenshot?: string;
  log?: string;
  issueScreenshots?: { image: string; summary: string }[];
}

export interface StabilityRenderingSample {
  at: number;
  elapsedMs: number;
  jankPercent?: number;
}

export const loopStatus = { running: '测试中', completed: '已完成', failed: '失败', stopped: '已停止' };
export const loopLoginStatus: Readonly<Record<string, string>> = { submitted: '已登录', skipped: '已跳过', failed: '失败', error: '失败' };
export function loopNativeReportLabel(record: Pick<StabilityLoopRecord, 'mode'>) {
  return record.mode === 'kea2' ? 'Kea2 报告' : 'Midscene 报告';
}

export function loopProgressMessage(record: StabilityLoopRecord) {
  if (record.mode === 'script') return record.message;
  return record.message.replace(/^正在执行第 \d+ 轮…$/, '正在运行 Kea2 探索…')
    .replace(/^第 \d+ 轮失败。/, '')
    .replace(/^第 \d+ 轮完成，正在等待内存采样…$/, '正在汇总 Kea2 探索结果…');
}

export function loopTiming(results: StabilityLoopRound[]) {
  const values = results.filter(round => round.status === 'passed' && round.timingMs !== undefined).map(round => round.timingMs!).sort((a, b) => a - b);
  return { count: values.length, p95: values[Math.ceil(values.length * 0.95) - 1] };
}

export function summarizeLoopEvents(events: StabilityLoopEvent[] = []) {
  const ended = new Map<string, number>();
  let restarts = 0;
  for (const event of events) {
    if (event.kind === 'anr') continue;
    if (event.kind !== 'start') ended.set(event.process, event.pid);
    else if (ended.has(event.process) && ended.get(event.process) !== event.pid) { restarts++; ended.delete(event.process); }
  }
  return { crashes: events.filter(event => event.kind === 'crash').length,
    anrs: events.filter(event => event.kind === 'anr').length, oom: events.filter(event => event.kind === 'oom').length, restarts };
}

export function summarizeLoop(results: StabilityLoopRound[]) {
  const samples = results.filter((round): round is StabilityLoopRound & { pssMb: number } => round.pssMb !== undefined);
  const baseline: typeof samples = [];
  let previous: StabilityLoopRound | undefined;
  for (const round of samples) {
    if (round.index !== (previous?.index ?? 0) + 1 || round.pids?.join(',') !== previous?.pids?.join(',')) baseline.length = 0;
    baseline.push(round);
    previous = round;
  }
  const recent = baseline.slice(-4);
  const growth = recent.length === 4 && recent.every((round, index) => index === 0 || round.pssMb > recent[index - 1].pssMb)
    && recent[3].pssMb - recent[0].pssMb >= Math.max(8, recent[0].pssMb * 0.05);
  return {
    samples, passed: results.filter(round => round.status === 'passed').length,
    measured: results.filter(round => round.status !== 'cancelled').length,
    peak: samples.length ? Math.max(...samples.map(round => round.pssMb)) : undefined,
    delta: baseline.length > 1 ? baseline.at(-1)!.pssMb - baseline[0].pssMb : undefined,
    trend: growth ? '疑似泄漏' : recent.length === 4 ? '未发现持续增长' : '样本不足'
  };
}

export const leakRule = '同一组进程最近连续四轮 PSS 逐轮上涨，且总增量达到 8 MB 和首轮 PSS 的 5%，标记为疑似泄漏。';
export const explorationLeakRule = 'Kea2 取每个完整分钟的 PSS 最低值作为趋势基线。同一组进程连续四个时间窗上涨且达到增量阈值时提示疑似泄漏，适合再用固定脚本复测。';

export function explorationMemory(samples: PerformancePoint[]) {
  const completeMinutes = Math.floor((samples.at(-1)?.elapsedMs ?? 0) / 60_000);
  const windows = new Map<number, { values: PerformancePoint[]; identities: Set<string> }>();
  for (const point of samples) {
    const minute = Math.floor(point.elapsedMs / 60_000);
    if (minute >= completeMinutes) continue;
    const window = windows.get(minute) ?? { values: [], identities: new Set<string>() };
    window.identities.add(point.memoryProcessIds?.join(',') || '');
    if (point.memoryProcessIds?.length) window.values.push(point);
    windows.set(minute, window);
  }
  return summarizeLoop([...windows].flatMap(([minute, window]) => window.values.length >= 3 && window.identities.size === 1 ? [{
    index: minute + 1, status: 'passed' as const, durationMs: 60_000, message: '', pids: window.values[0].memoryProcessIds,
    pssMb: Math.min(...window.values.map(point => point.memoryPssMb))
  }] : []));
}
