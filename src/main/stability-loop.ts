import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Device, Settings, StabilityOptions } from '../shared/types';
import type { StabilityLoopEvidence, StabilityLoopInput, StabilityLoopRecord, StabilityLoopRound } from '../shared/stability-loop';
import { explorationEndLabels } from '../shared/exploration';
import { findDevice } from '../shared/devices';
import { atomicWrite } from './atomic-write';
import { redact } from './domain';
import { executeRegression, type PlaybackResult } from './regression-execution';
import { validateRegressionYaml } from './regression-yaml';
import { readAppMemory, readPerformance, sumAppMemory } from './performance-probe';
import { PerformanceMonitor } from './performance';
import { adbCommand, readDeviceLogs, screenshot } from './adb';
import { captureUiSnapshot } from './android-ui';
import { parseRendering, parseStabilityEvents, readLoopEvents, readLoopResources, renderingDelta } from './stability-evidence';
import type { StabilityRunHooks } from './stability';

export function validateStabilityLoop(input: StabilityLoopInput) {
  if (!input || !['script', 'kea2'].includes(input.mode)) throw new Error('请选择运行方式。');
  if (input.mode === 'script' && (typeof input.scriptId !== 'string' || !input.scriptId)) throw new Error('请选择已同步的录制脚本。');
  if (!['rounds', 'time'].includes(input.stopBy)) throw new Error('请选择按时间或按轮数运行。');
  if (input.stopBy === 'rounds' && (!Number.isInteger(input.rounds) || input.rounds! < 1 || input.rounds! > 500)) throw new Error('循环次数须为 1–500 的整数。');
  if (!Number.isInteger(input.settleSeconds) || input.settleSeconds < 0 || input.settleSeconds > 300) throw new Error('采样等待时间须为 0–300 秒。');
  if (input.stopBy === 'time' && (!Number.isInteger(input.maxMinutes) || input.maxMinutes! < 1 || input.maxMinutes! > 1440)) throw new Error('运行时间须为 1–1440 分钟。');
  if (input.mode === 'kea2' && input.stopBy !== 'time') throw new Error('Kea2 探索仅支持按时间运行。');
  if (input.mode === 'script' && input.stopBy !== 'rounds') throw new Error('录制脚本仅支持按轮数运行。');
  if (input.successText !== undefined && (typeof input.successText !== 'string' || input.successText.length > 200)) throw new Error('成功检查文字不能超过 200 个字符。');
  const timing = input.timing;
  if (timing && (!Number.isInteger(timing.from) || !Number.isInteger(timing.to) || timing.from < 1 || timing.to < timing.from || timing.to > 10000 ||
    !['response', 'recovery'].includes(timing.purpose))) throw new Error('请输入有效的计时起点和终点步骤序号。');
  if (timing?.purpose === 'recovery' && !input.successText?.trim()) throw new Error('恢复测试需要填写成功检查文字。');
  if (input.mode === 'kea2' && timing) throw new Error('计时区间需要使用录制脚本。');
}

type ExplorationOutcome = PlaybackResult & { exploration: NonNullable<StabilityLoopRound['exploration']>; logs: string[]; sessionId?: string; nativeReportReady?: boolean };

export class StabilityLoops {
  private root: string;
  private records = new Map<string, StabilityLoopRecord>();
  private active?: { record: StabilityLoopRecord; abort: AbortController; done?: Promise<void> };
  private performance: PerformanceMonitor;

  constructor(dataPath: string, private adbPath: string, private workerPath: string,
    private explore: (record: StabilityLoopRecord, signal: AbortSignal, options: StabilityOptions, hooks: StabilityRunHooks) => Promise<ExplorationOutcome>) {
    this.root = path.join(dataPath, 'stability-loops');
    fs.mkdirSync(this.root, { recursive: true });
    this.performance = new PerformanceMonitor(this.root, adbPath, () => undefined, (adb, device, app, signal) => readPerformance(adb, device, app, signal, true), 2000, true);
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[a-f\d-]{36}$/.test(entry.name)) continue;
      try {
        const record = JSON.parse(fs.readFileSync(path.join(this.root, entry.name, 'run.json'), 'utf8')) as StabilityLoopRecord;
        if (record.id !== entry.name || !Array.isArray(record.results)) continue;
        if (record.status === 'running') {
          Object.assign(record, { status: 'stopped', finishedAt: new Date().toISOString(), currentRound: undefined, message: '上次测试因工作台退出而中断。' });
          this.save(record);
        }
        this.records.set(record.id, record);
      } catch { /* Other runs remain available. */ }
    }
  }

  list() { return [...this.records.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)); }
  get usesKea2() { return this.active?.record.mode === 'kea2'; }
  isUsingDevice(device: Device) { return Boolean(this.active && findDevice([device], this.active.record.deviceId)); }
  get(id: string) {
    const record = this.records.get(id);
    if (!record) throw new Error('找不到这次稳定性测试。');
    return record;
  }

  performanceFor(id: string) {
    const { performanceId } = this.get(id);
    return performanceId ? this.performance.read(performanceId) : undefined;
  }

  evidence(id: string, index: number): StabilityLoopEvidence {
    const record = this.get(id);
    const round = record.results.find(item => item.index === index);
    if (!round) throw new Error('找不到这轮测试。');
    const dir = path.join(this.directory(record), `round-${index}`);
    const read = (name: string) => {
      try { return fs.readFileSync(path.join(dir, name)); } catch { return undefined; }
    };
    const png = round.screenshot ? read('failure.png') : undefined;
    const issueScreenshots = round.issueScreenshots?.flatMap(item => {
      if (!/^issue-\d+\.png$/.test(item.name)) return [];
      const image = read(item.name);
      return image ? [{ image: `data:image/png;base64,${image.toString('base64')}`, summary: item.summary }] : [];
    });
    return { screenshot: png ? `data:image/png;base64,${png.toString('base64')}` : undefined, log: round.log ? read('failure.log')?.toString('utf8') : undefined, issueScreenshots };
  }

  start(input: StabilityLoopInput, device: Device, scriptName: string, settings: Settings,
    load: (() => Promise<{ yaml: string; revision: string }>) | undefined, secrets: string[], kea2?: StabilityOptions) {
    validateStabilityLoop(input);
    if (this.active) throw new Error('已有稳定性测试正在运行。');
    const record: StabilityLoopRecord = {
      mode: input.mode, scriptId: input.scriptId, deviceId: device.id, packageName: input.packageName, settleSeconds: input.settleSeconds,
      stopBy: input.stopBy, rounds: input.stopBy === 'rounds' ? input.rounds : undefined, maxMinutes: input.stopBy === 'time' ? input.maxMinutes : undefined,
      successText: input.mode === 'script' ? input.successText?.trim() : undefined, timing: input.timing?.purpose === 'recovery' ? { ...input.timing } : undefined,
      id: randomUUID(), scriptName, deviceLabel: device.label, startedAt: new Date().toISOString(), status: 'running',
      message: input.mode === 'script' ? '正在读取录制脚本…' : '正在准备 Kea2…', results: []
    };
    fs.mkdirSync(this.directory(record));
    try { record.performanceId = this.performance.start(device, input.packageName).id; }
    catch (error) { record.eventsError = `性能采集启动失败。${(error as Error).message}`; }
    try { this.save(record); }
    catch (error) { if (record.performanceId) this.performance.stop(record.performanceId); throw error; }
    this.records.set(record.id, record);
    const active = { record, abort: new AbortController(), done: undefined as Promise<void> | undefined };
    this.active = active;
    const runSecrets = kea2?.login ? [...secrets, kea2.login.password, kea2.login.username] : secrets;
    active.done = this.run(record, active.abort.signal, structuredClone(settings), load, runSecrets, kea2);
    return record;
  }

  private directory(record: StabilityLoopRecord) { return path.join(this.root, record.id); }
  folder(id: string) { return path.join(this.root, this.get(id).id); }
  private save(record: StabilityLoopRecord) { atomicWrite(path.join(this.directory(record), 'run.json'), JSON.stringify(record)); }

  private async run(record: StabilityLoopRecord, manual: AbortSignal, settings: Settings,
    load: (() => Promise<{ yaml: string; revision: string }>) | undefined, secrets: string[], kea2?: StabilityOptions) {
    const errorText = (error: unknown) => redact(error instanceof Error ? error.message : String(error), secrets).slice(0, 1600);
    const deadline = record.maxMinutes === undefined ? undefined : AbortSignal.timeout(record.maxMinutes * 60_000);
    const signal = deadline ? AbortSignal.any([manual, deadline]) : manual;
    const shell = (args: string[], limit: AbortSignal) => adbCommand(this.adbPath, ['-s', record.deviceId, ...args], 8000, limit);
    const rendering = (limit: AbortSignal) => shell(['shell', 'dumpsys', 'gfxinfo', record.packageName, 'framestats'], limit).then(parseRendering).catch(() => undefined);
    const start = shell(['shell', 'date', '+%s.%N'], signal).then(output => Number(output.trim()) * 1000).catch(() => NaN);
    const firstRendering = rendering(signal);
    const renderingAbort = new AbortController();
    const renderingSignal = AbortSignal.any([signal, renderingAbort.signal]);
    const startedAt = Date.parse(record.startedAt);
    let lastRendering: Awaited<typeof firstRendering>;
    let lastRenderingAt = startedAt;
    const addRenderingSample = (current: Awaited<typeof firstRendering>, at: number) => {
      if (at <= lastRenderingAt) return;
      const delta = current && lastRendering && renderingDelta(lastRendering, current);
      lastRendering = current;
      lastRenderingAt = at;
      (record.renderingSamples ??= []).push({ at, elapsedMs: at - startedAt,
        jankPercent: delta?.frames ? 100 * delta.janky / delta.frames : undefined });
      if (!delta) return;
      const total = record.rendering ??= { frames: 0, janky: 0, frozen: 0 };
      total.frames += delta.frames;
      total.janky += delta.janky;
      total.frozen = (total.frozen ?? 0) + delta.frozen;
    };
    const renderingWork = (async () => {
      lastRendering = await firstRendering;
      for (let at = startedAt + 10_000; ; at += 10_000) {
        await delay(Math.max(0, at - Date.now()), undefined, { signal: renderingSignal });
        const current = await rendering(renderingSignal);
        renderingSignal.throwIfAborted();
        addRenderingSample(current, Date.now());
      }
    })().catch(() => undefined);
    const events = new Map<string, NonNullable<StabilityLoopRecord['events']>[number]>();
    let status: StabilityLoopRecord['status'] = 'completed';
    let message = '已完成全部循环。';
    const collectEvents = async (limit: AbortSignal) => {
      const since = await start;
      if (!Number.isFinite(since) || since <= 0) { record.eventsError ||= '无法读取 Android 时钟，退出和重启统计不可用。'; return; }
      try {
        for (const event of parseStabilityEvents(await readLoopEvents(this.adbPath, record.deviceId, limit), record.packageName, since)) {
          events.set(`${event.at}:${event.pid}:${event.kind}:${event.text}`, { ...event, text: redact(event.text, secrets) });
        }
        record.events = [...events.values()].sort((a, b) => a.at - b.at);
      } catch (error) { if (!limit.aborted) record.eventsError = `Android 事件日志读取失败。${errorText(error)}`; }
    };
    try {
      let playback = '';
      if (load) {
        const script = await load();
        signal.throwIfAborted();
        const prepared = validateRegressionYaml(script.yaml, record.packageName, false);
        if (record.timing && record.timing.to > prepared.stepCount) throw new Error(`脚本有 ${prepared.stepCount} 个操作步骤，请检查计时区间。`);
        playback = prepared.playback;
        record.revision = script.revision;
      }
      await Promise.all([start, firstRendering]);
      const exploring = record.mode === 'kea2';
      if (exploring && !kea2) throw new Error('缺少 Kea2 探索配置。');
      const roundLimit = exploring ? 1 : record.rounds!;
      for (let index = 1; index <= roundLimit; index++) {
        signal.throwIfAborted();
        record.currentRound = exploring ? undefined : index;
        if (!exploring) record.message = `正在执行第 ${index} 轮…`;
        const started = Date.now();
        const reportDir = path.join(this.directory(record), `round-${index}`);
        const issueScreenshots: NonNullable<StabilityLoopRound['issueScreenshots']> = [];
        const captures: Promise<void>[] = [];
        const capturing = new Set<string>();
        const captureIssue = (summary: string) => {
          if (capturing.has(summary)) return;
          capturing.add(summary);
          const name = `issue-${captures.length + 1}.png`;
          const caption = `${new Date().toLocaleTimeString('zh-CN', { hour12: false })} · ${summary}`;
          captures.push(screenshot(this.adbPath, record.deviceId).then(async image => {
            await fs.promises.mkdir(reportDir, { recursive: true });
            await fs.promises.writeFile(path.join(reportDir, name), image);
            issueScreenshots.push({ name, summary: caption });
          }).catch(() => undefined).finally(() => { capturing.delete(summary); }));
        };
        const outcome = exploring ? await this.explore(record, signal, kea2!, {
          onIssue: captureIssue,
          onPhase: phase => { record.message = phase === 'login' ? '正在自动登录被测应用…' : '正在运行 Kea2 探索…'; }
        }) : await executeRegression({ adbPath: this.adbPath, workerPath: this.workerPath, name: record.scriptName,
          deviceId: record.deviceId, settings, yaml: playback, launch: index === 1 ? record.packageName : undefined,
          resetScroll: true, reportDir, signal });
        const round: StabilityLoopRound = { index, status: outcome.status, durationMs: Date.now() - started, message: errorText(outcome.message) };
        if ('exploration' in outcome) {
          const explorationOutcome = outcome as ExplorationOutcome;
          round.exploration = explorationOutcome.exploration;
          if (explorationOutcome.sessionId) record.kea2SessionId = explorationOutcome.sessionId;
          if (explorationOutcome.nativeReportReady !== undefined) record.nativeReportReady = explorationOutcome.nativeReportReady;
          await Promise.all(captures);
          if (issueScreenshots.length) round.issueScreenshots = issueScreenshots;
        } else if (!record.midsceneReport && outcome.report && fs.existsSync(outcome.report) && path.resolve(outcome.report).startsWith(path.resolve(reportDir) + path.sep)) {
          // 回放报告会被下一轮覆盖，保留首轮报告供「Midscene 报告」导出。
          const kept = 'midscene-report.html';
          await fs.promises.copyFile(outcome.report, path.join(this.directory(record), kept));
          record.midsceneReport = kept;
          record.nativeReportReady = true;
        }
        await this.save(record);
        record.results.push(round);
        if (exploring && outcome.status === 'failed') {
          await this.saveFailure(record, round, reportDir, secrets, (outcome as ExplorationOutcome).logs);
          throw new Error(round.message);
        }
        signal.throwIfAborted();
        if (exploring) {
          const reason = round.exploration?.endReason;
          message = reason && reason !== 'manual' ? `${explorationEndLabels[reason]}，已保留已有结果。` : 'Kea2 探索已完成。';
          break;
        }
        const failedStep = outcome.steps.find(step => step.status === 'failed');
        if (failedStep) round.failedStep = errorText(`${failedStep.task} · 第 ${failedStep.index} 步 ${failedStep.name}`);
        if (record.timing) {
          const steps = outcome.steps.slice(record.timing.from - 1, record.timing.to);
          const duration = Date.parse(steps.at(-1)?.endedAt || '') - Date.parse(steps[0]?.startedAt || '');
          if (steps.length === record.timing.to - record.timing.from + 1 && steps.every(step => step.status === 'passed') && Number.isFinite(duration) && duration >= 0) round.timingMs = duration;
        }
        if (outcome.status === 'failed') {
          await this.saveFailure(record, round, reportDir, secrets);
          throw new Error(`第 ${index} 轮失败。${round.message}`);
        }
        record.message = `第 ${index} 轮完成，正在等待内存采样…`;
        await delay(record.settleSeconds * 1000, undefined, { signal });
        if (record.successText) {
          try {
            const snapshot = await captureUiSnapshot(this.adbPath, record.deviceId);
            if (!snapshot.nodes.some(node => node.text.includes(record.successText!) || node.description.includes(record.successText!))) throw new Error(`当前页面未找到「${record.successText}」。`);
          } catch (error) {
            signal.throwIfAborted();
            round.status = 'failed'; round.failedStep = '轮末成功检查'; round.message = errorText(error);
            await this.saveFailure(record, round, reportDir, secrets);
            throw new Error(`第 ${index} 轮失败。${round.message}`);
          }
        }
        try {
          const processes = await readAppMemory(this.adbPath, record.deviceId, record.packageName, signal, true);
          if (!processes.length) round.sampleError = '采样时应用没有运行中的进程。';
          else {
            const memory = sumAppMemory(processes);
            round.pssMb = memory.pssKb / 1024;
            if (memory.rssKb !== undefined) round.rssMb = memory.rssKb / 1024;
            if (memory.ussKb !== undefined) round.ussMb = memory.ussKb / 1024;
            round.pids = processes.map(process => process.pid).sort((a, b) => a - b);
            Object.assign(round, await readLoopResources(this.adbPath, record.deviceId, record.packageName, round.pids, signal));
          }
        } catch (error) {
          signal.throwIfAborted();
          round.sampleError = errorText(error);
        }
        await collectEvents(signal);
        this.save(record);
        await fs.promises.rm(reportDir, { recursive: true, force: true }).catch(() => undefined);
      }
      signal.throwIfAborted();
    } catch (error) {
      status = manual.aborted ? 'stopped' : deadline?.aborted ? 'completed' : 'failed';
      message = manual.aborted ? '已停止测试，已保留已有结果。' : deadline?.aborted ? '已达到运行时间上限，已保留已有结果。' : errorText(error);
    } finally {
      const finishedAt = new Date().toISOString();
      renderingAbort.abort();
      if (record.performanceId) {
        try { this.performance.stop(record.performanceId); } catch { /* The run still retains its round samples. */ }
      }
      const finalSignal = AbortSignal.timeout(3500);
      const [, after] = await Promise.all([renderingWork, rendering(finalSignal), collectEvents(finalSignal)]);
      addRenderingSample(after, Date.parse(finishedAt));
      Object.assign(record, { status, message, finishedAt, currentRound: undefined });
      this.active = undefined;
      try { this.save(record); } catch { record.message += ' 本次记录暂时无法保存到本地。'; }
    }
  }

  private async saveFailure(record: StabilityLoopRecord, round: StabilityLoopRound, directory: string, secrets: string[], engineLogs: string[] = []) {
    await fs.promises.mkdir(directory, { recursive: true });
    await Promise.all([
      round.issueScreenshots?.length ? Promise.resolve() : screenshot(this.adbPath, record.deviceId).catch(() => fs.promises.readFile(path.join(directory, 'case-0.png'))).then(async png => {
        await fs.promises.writeFile(path.join(directory, 'failure.png'), png); round.screenshot = true;
      }).catch(() => undefined),
      readDeviceLogs(this.adbPath, record.deviceId, 'recent').then(async logs => {
        const summary = logs.text.split(/\r?\n/).filter(line => line.includes(record.packageName) || round.pids?.some(pid => new RegExp(`\\s${pid}\\s`).test(line))).slice(-200).join('\n');
        const combined = [...engineLogs.slice(-100), summary].filter(Boolean).join('\n');
        if (!combined) return;
        await fs.promises.writeFile(path.join(directory, 'failure.log'), redact(combined, secrets), 'utf8'); round.log = true;
      }).catch(() => undefined)
    ]);
  }

  async stop(id?: string) {
    const active = this.active;
    if (!active || (id !== undefined && active.record.id !== id)) return;
    active.abort.abort();
    await active.done;
  }
}
