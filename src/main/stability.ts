import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, execFile, type ChildProcess } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { adbCommand } from './adb';
import { redact } from './domain';
import { validatePackageName, readPerformance } from './performance-probe';
import { PerformanceMonitor } from './performance';
import { atomicWrite } from './atomic-write';
import { figmaScope } from './figma-catalog';
import { FigmaCoverage, figmaCoverageReport } from './figma-coverage';
import type { ExplorationScreen } from './figma-match';
import type { Device, StabilityOptions, StabilitySession, StabilityState, StabilitySummary, StabilityUpdate } from '../shared/types';
import { explorationCrudLabels, explorationEndLabels, explorationStillEvents, formatCrudAbandon, formatExplorationCrud, validExplorationLogin, validOptionalExplorationLogin, type ExplorationCrudStep } from '../shared/exploration';

const validId = (id: string) => typeof id === 'string' && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(id);
const live = (status: StabilitySummary['status']) => ['starting', 'running', 'stopping'].includes(status);
const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
export type StabilityRunHooks = { onIssue?: (summary: string) => void; onPhase?: (phase: 'login' | 'running') => void };
type Active = StabilityRunHooks & { summary: StabilitySummary; login?: StabilityOptions['login']; child?: ChildProcess; completion?: Promise<void>; stopRequested: boolean; timer?: ReturnType<typeof setInterval>; deadline?: ReturnType<typeof setTimeout>; logOffset: number; outputTail: string; logs: string[]; finishing: boolean; cleanupError?: string; cleanup?: Promise<void>; lastStepAt: number; lastHealthAt: number; checkingHealth: boolean; engineFinished: boolean; designs?: FigmaCoverage; coverageAbort?: AbortController; coverageWork?: Promise<void>; coverageComplete?: boolean };
type Dependencies = { command?: typeof adbCommand; launch?: (config: string, cwd: string) => ChildProcess; performanceProbe?: typeof readPerformance; stopTimeoutMs?: number; stallMs?: number; pollMs?: number };

export function validateStabilityOptions(value: StabilityOptions, purpose?: StabilitySummary['purpose']): StabilityOptions {
  if (!value || typeof value !== 'object') throw new Error('测试配置无效。');
  const exploratory = value.exploratory === true;
  if (exploratory) value = { ...value, monitorPerformance: false };
  for (const [key, min, max] of [['minutes', exploratory ? 0 : 1, 1440], ['throttleMs', 50, 10000], ['maxEvents', 0, 10000000]] as const) {
    if (!Number.isInteger(value[key]) || value[key] < min || value[key] > max) throw new Error(`${{ minutes: '测试时长', throttleMs: '操作间隔', maxEvents: '事件上限' }[key]}应为 ${min}–${max} 的整数。`);
  }
  if (typeof value.monitorPerformance !== 'boolean') throw new Error('性能采集选项无效。');
  if (value.takeScreenshots !== undefined && typeof value.takeScreenshots !== 'boolean') throw new Error('逐步截图选项无效。');
  const result: StabilityOptions = { ...(exploratory ? { exploratory } : {}), minutes: value.minutes, throttleMs: value.throttleMs, maxEvents: value.maxEvents, monitorPerformance: value.monitorPerformance, takeScreenshots: value.takeScreenshots ?? false };
  if (exploratory && value.exerciseCrud !== undefined) {
    if (typeof value.exerciseCrud !== 'boolean') throw new Error('新建、保存、编辑和删除选项无效。');
    result.exerciseCrud = value.exerciseCrud;
  }
  if (exploratory && value.figmaLink !== undefined) {
    if (typeof value.figmaLink !== 'string') throw new Error('Figma 链接格式无效。');
    if (value.figmaLink.trim()) result.figmaLink = figmaScope(value.figmaLink).link;
  }
  if (exploratory) {
    if (!validOptionalExplorationLogin(value.login)) throw new Error('自动登录的账号和密码请同时填写，或全部留空。');
    if (validExplorationLogin(value.login)) {
      result.login = { username: value.login.username.trim(), password: value.login.password };
    }
    if (purpose !== 'loop' || result.figmaLink) result.explorationStillEvents = explorationStillEvents;
  }
  if (value.script) {
    if (typeof value.script.name !== 'string' || !/\.py$/i.test(value.script.name) || typeof value.script.content !== 'string' || !value.script.content.trim() || Buffer.byteLength(value.script.content, 'utf8') > 1024 * 1024) throw new Error('请选择非空且不超过 1 MB 的 Python 规则脚本。');
    result.script = { name: path.basename(value.script.name).slice(0, 160), content: value.script.content };
  }
  return result;
}

export function parseStabilityLog(text: string) {
  const steps = [...text.matchAll(/Sending monkeyEvent\s*\((\d+)/g)].map(match => Number(match[1]));
  const statistics = [...text.matchAll(/App appears\s+(\d+)\s+crash,\s+(\d+)\s+anr/g)].at(-1);
  return {
    steps: Math.max(0, ...steps),
    crashes: statistics ? Number(statistics[1]) : (text.match(/\*\*\* ERROR \*\*\* \/\/ CRASH:/g) || []).length,
    anrs: statistics ? Number(statistics[2]) : (text.match(/\*\*\* ERROR \*\*\* ANR in /g) || []).length
  };
}

export class StabilityRunner {
  private directory: string;
  private summaries = new Map<string, StabilitySummary>();
  private current?: Active;
  private monitor: PerformanceMonitor;
  private command: typeof adbCommand;
  private launch: (config: string, cwd: string) => ChildProcess;
  private timeout: number;
  private stallMs: number;
  private pollMs: number;

  constructor(dataPath: string, private adbPath: string, private runtimePath: string, private bridgePath: string, private notify: (update: StabilityUpdate) => void, dependencies: Dependencies = {}) {
    this.directory = path.join(dataPath, 'stability');
    fs.mkdirSync(this.directory, { recursive: true });
    this.command = dependencies.command || adbCommand;
    this.timeout = dependencies.stopTimeoutMs ?? 20000;
    this.stallMs = dependencies.stallMs ?? 45000;
    this.pollMs = dependencies.pollMs ?? 1000;
    this.launch = dependencies.launch || ((config, cwd) => spawn(path.join(runtimePath, 'python.exe'), ['-B', '-u', bridgePath, config], {
      cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', PYTHONDONTWRITEBYTECODE: '1', ANDROIDER_DATA_DIR: dataPath }
    }));
    this.monitor = new PerformanceMonitor(this.directory, adbPath, update => {
      const active = this.current;
      if (!active || active.summary.performanceId !== update.session.id) return;
      if (update.session.error) { active.summary.performanceError = update.session.error; void this.checkHealth(active); }
      this.notify({ session: this.publicSummary(active.summary), sample: update.sample, performance: update.session });
    }, dependencies.performanceProbe);
    for (const entry of fs.readdirSync(this.directory, { withFileTypes: true })) {
      if (!entry.isDirectory() || !validId(entry.name)) continue;
      try {
        const summary: StabilitySummary = JSON.parse(fs.readFileSync(path.join(this.directory, entry.name, 'session.json'), 'utf8'));
        if (summary.id !== entry.name) continue;
        delete summary.options.login;
        if (live(summary.status)) {
          fs.writeFileSync(path.join(this.directory, entry.name, 'STOP'), 'stop');
          const recovered = parseStabilityLog(this.tail(path.join(this.directory, entry.name, 'execution.log')));
          summary.steps = Math.max(summary.steps, recovered.steps);
          summary.status = 'interrupted'; summary.finishedAt = new Date().toISOString(); summary.error = '上次测试因程序退出而中断，已保留已有结果。';
          this.save(summary); this.report(summary);
        }
        const nativeReady = fs.existsSync(path.join(this.directory, entry.name, `res_${summary.id}`, 'bug_report.html'));
        if (summary.nativeReportReady !== nativeReady) { this.report(summary); this.save(summary); }
        this.summaries.set(summary.id, summary);
      } catch { /* Isolate a damaged history record. */ }
    }
  }

  get active() { return this.current && this.publicSummary(this.current.summary); }
  private publicSummary(summary: StabilitySummary): StabilitySummary {
    const result = structuredClone(summary);
    // The rule source is kept with the session, not repeatedly broadcast over IPC.
    if (result.options.script) result.options.script.content = '';
    return result;
  }
  state(): StabilityState {
    const ready = fs.existsSync(path.join(this.runtimePath, 'python.exe')) && fs.existsSync(this.bridgePath);
    return { activeId: this.current?.summary.id, sessions: [...this.summaries.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).map(summary => this.publicSummary(summary)), engine: { ready, version: '1.2.4', ...(!ready ? { error: 'Kea2 运行环境缺失，请重新下载完整的 Androider 便携包。开发环境请运行 npm run prepare:kea2。' } : {}) } };
  }
  read(id: string): StabilitySession {
    const summary = this.summaries.get(id);
    if (!validId(id) || !summary) throw new Error('测试记录不存在。');
    const log = path.join(this.folder(id), 'execution.log');
    const logs = this.current?.summary.id === id ? [...this.current.logs] : this.tail(log).split(/\r?\n/).filter(Boolean).slice(-400);
    return { ...this.publicSummary(summary), options: structuredClone(summary.options), logs, ...(summary.performanceId ? { performance: this.monitor.read(summary.performanceId) } : {}) };
  }
  folder(id: string) {
    if (!validId(id) || !this.summaries.has(id)) throw new Error('测试记录不存在。');
    return path.join(this.directory, id);
  }
  reportFile(id: string, native = false) {
    const file = native ? path.join(this.folder(id), `res_${id}`, 'bug_report.html') : path.join(this.folder(id), 'index.html');
    if (!fs.existsSync(file)) throw new Error('报告尚未生成，请等待测试结束。');
    return file;
  }
  start(device: Device, packageName: string, input: StabilityOptions, figmaToken = '', purpose?: StabilitySummary['purpose'], hooks?: StabilityRunHooks): StabilitySession {
    if (this.current) throw new Error('已有测试正在运行，请先停止或等待结束。');
    validatePackageName(packageName);
    const { login, ...options } = validateStabilityOptions(input, purpose);
    if (purpose) delete options.exerciseCrud;
    if (options.figmaLink && !figmaToken) throw new Error('请先在「Figma 连接配置」保存有读取权限的令牌，或留空 Figma 链接。');
    if (!this.state().engine.ready) throw new Error(this.state().engine.error);
    const summary: StabilitySummary = { id: randomUUID(), deviceId: device.id, deviceLabel: device.label, packageName, options, ...(purpose ? { purpose } : {}), status: 'starting', startedAt: new Date().toISOString(), engineVersion: '1.2.4', steps: 0, crashCount: 0, anrCount: 0, ruleExecutions: 0, ruleFailures: 0, ruleErrors: 0, reportReady: false, nativeReportReady: false };
    fs.mkdirSync(path.join(this.directory, summary.id));
    this.summaries.set(summary.id, summary); this.save(summary);
    const active: Active = { summary, login, ...hooks, stopRequested: false, logOffset: 0, outputTail: '', logs: [], finishing: false, lastStepAt: Date.now(), lastHealthAt: 0, checkingHealth: false, engineFinished: false };
    if (options.figmaLink) {
      active.designs = new FigmaCoverage(this.folder(summary.id));
      active.coverageAbort = new AbortController();
    }
    this.current = active; this.notify({ session: this.publicSummary(summary) });
    active.completion = this.execute(active, figmaToken).catch(error => this.finish(active, active.stopRequested && !active.child ? 'stopped' : 'failed',
      active.stopRequested && !active.child ? undefined : String(error?.message || error)));
    return this.read(summary.id);
  }
  async stop(id: string): Promise<StabilitySession> {
    this.folder(id);
    const active = this.current;
    if (active?.summary.id === id) {
      if (!active.stopRequested) {
        active.stopRequested = true; active.summary.status = 'stopping';
        active.coverageAbort?.abort();
        clearTimeout(active.deadline);
        fs.writeFileSync(path.join(this.folder(id), 'STOP'), 'stop');
        this.log(active, '正在停止探索并保存报告…'); this.publish(active);
        if (active.child) active.deadline = setTimeout(() => void this.forceStop(active), this.timeout);
      }
      await active.completion;
    }
    return this.read(id);
  }
  async stopActive() { if (this.current) await this.stop(this.current.summary.id); }

  async waitForCompletion(id: string): Promise<StabilitySummary> {
    this.folder(id);
    if (this.current?.summary.id === id) await this.current.completion;
    return this.publicSummary(this.summaries.get(id)!);
  }

  private async execute(active: Active, figmaToken: string) {
    const summary = active.summary, directory = this.folder(summary.id);
    const existing = (await this.command(this.adbPath, ['-s', summary.deviceId, 'shell', 'ps', '-A', '-o', 'PID,ARGS'])).split(/\r?\n/).filter(line => /com\.android\.commands\.monkey/.test(line));
    if (existing.length) throw new Error('此设备已有 Monkey/Fastbot 测试进程，请先结束该测试，避免互相干扰。');
    if (active.stopRequested) return this.finish(active, 'stopped');
    if (active.designs && summary.options.figmaLink) {
      this.log(active, '正在读取 Figma 文件和导出设计图，设备探索将在导入完成后开始。');
      try { await active.designs.prepare(summary.options.figmaLink, figmaToken, active.coverageAbort!.signal); }
      finally { summary.figmaCoverage = active.designs.progress(); }
      if (active.stopRequested) return this.finish(active, 'stopped');
      const { total, unavailable } = summary.figmaCoverage;
      this.log(active, `Figma 覆盖清单已导入，共 ${total} 个画板${unavailable ? `，其中 ${unavailable} 个设计图不可用` : ''}。`);
    }
    if (summary.options.script) fs.writeFileSync(path.join(directory, 'rules.py'), summary.options.script.content, 'utf8');
    const config = path.join(directory, 'engine.json');
    fs.writeFileSync(config, JSON.stringify({
      action: 'run', id: summary.id, directory, adbPath: this.adbPath, parentPid: process.pid, deviceId: summary.deviceId, packageName: summary.packageName,
      minutes: summary.options.minutes, throttleMs: summary.options.throttleMs, maxEvents: summary.options.maxEvents,
      explorationStillEvents: summary.options.explorationStillEvents, exerciseCrud: summary.options.exerciseCrud, takeScreenshots: summary.options.takeScreenshots,
      script: Boolean(summary.options.script), autoLogin: Boolean(active.login), captureIssues: Boolean(active.onIssue), stopFile: path.join(directory, 'STOP'),
      deviceRoot: `/sdcard/.androider-stability/${summary.id}`, figmaCoverage: Boolean(active.designs), inAppGuard: true
    }));
    this.log(active, `正在启动 Kea2 ${summary.engineVersion}，测试应用 ${summary.packageName}。`);
    this.log(active, summary.options.takeScreenshots ? '逐步截图已开启，将保存每个探索事件的截图。' : '逐步截图已关闭。');
    await new Promise<void>((resolve, reject) => {
      const child = this.launch(config, directory); active.child = child;
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(active.login ? JSON.stringify(active.login) + '\n' : undefined);
      for (const stream of [child.stdout, child.stderr]) {
        const decoder = new StringDecoder('utf8'); let pending = '';
        stream?.on('data', chunk => { pending += decoder.write(chunk); const lines = pending.split(/\r?\n/); pending = lines.pop()!; for (const line of lines) this.output(active, line); });
        stream?.on('end', () => { pending += decoder.end(); if (pending) this.output(active, pending); });
      }
      child.once('error', reject);
      child.once('close', code => { summary.exitCode = code ?? -1; resolve(); });
      active.timer = setInterval(() => this.poll(active), this.pollMs);
      if (summary.options.minutes) active.deadline = setTimeout(() => {
        this.log(active, '测试超过允许时长，正在停止。');
        active.cleanupError = '测试引擎超时，已停止并保留已有结果。';
        void this.stop(summary.id);
      }, (summary.options.minutes * 60 + 180) * 1000);
    });
    await active.coverageWork;
    this.poll(active);
    let error = active.cleanupError;
    const code = summary.exitCode;
    if (!active.stopRequested && ['failed', 'error'].includes(summary.loginResult?.status || '')) {
      error ||= `自动登录失败。${summary.loginResult?.reason || ''}`;
    }
    if (!active.stopRequested && !active.engineFinished) error ||= `测试引擎异常退出（退出码 ${code}），未完成正常收尾；请查看连接及执行日志。`;
    if (!active.stopRequested && (code === undefined || code < 0 || code > 3)) error ||= `Kea2 执行失败（退出码 ${code}），请查看执行日志。`;
    if (!active.stopRequested && code === 0 && summary.steps === 0 && summary.endReason !== 'figma') error ||= '引擎未产生探索事件，请查看日志检查设备及应用兼容性。';
    if (!error && summary.options.exploratory) {
      if (active.stopRequested && summary.endReason !== 'figma') summary.endReason = 'manual';
      else if (!summary.endReason && summary.options.maxEvents && summary.steps >= summary.options.maxEvents) summary.endReason = 'events';
    }
    if (code !== undefined && code >= 0 && code <= 3 && (code & 2) && summary.crashCount + summary.anrCount === 0) this.log(active, '引擎报告存在崩溃或 ANR，请在原生报告中查看详情。');
    await this.finish(active, error ? 'failed' : active.stopRequested ? 'stopped' : 'completed', error);
  }
  private output(active: Active, line: string) {
    if (line.startsWith('@@ANDROIDER@@')) {
      try {
        const event = JSON.parse(line.slice('@@ANDROIDER@@'.length));
        if (event.issue === 'rule-failure') active.onIssue?.('业务规则断言失败');
        if (event.issue === 'rule-error') active.onIssue?.('业务规则执行错误');
        if (active.summary.options.exerciseCrud && Object.hasOwn(explorationCrudLabels, event.crudStep)) {
          const step: ExplorationCrudStep = event.crudStep;
          const steps = active.summary.crudSteps ??= [];
          if (!steps.includes(step)) {
            steps.push(step);
            this.log(active, `${explorationCrudLabels[step]}：已通过应用界面验证。`);
            this.publish(active);
          }
        }
        if (active.summary.options.exerciseCrud && event.crudError === true) {
          this.log(active, '业务流程操作失败，继续探索应用。已验证的步骤会保存到报告。');
        }
        if (event.inAppGuard === 'error') {
          this.log(active, `应用内探索规则执行失败：${String(event.guardDetail || '未知错误')}`);
        } else if (typeof event.inAppGuard === 'string' && Number.isSafeInteger(event.guardCount)) {
          active.summary.inAppGuardCount = event.guardCount;
          const reasons: Record<string, string> = { shade: '收起 Android 快捷设置', airplane: '关闭飞行模式', outside: '返回被测应用', outside_failed: '无法返回被测应用' };
          if (event.guardCount <= 3 || event.guardCount % 10 === 0) this.log(active, `应用内探索规则：${reasons[event.inAppGuard] || '回到被测应用'}（第 ${event.guardCount} 次纠正）。`);
          this.publish(active);
        }
        if (active.login && event.loginResult && typeof event.loginResult.status === 'string') {
          const status = event.loginResult.status;
          const reason = typeof event.loginResult.reason === 'string' ? this.redactLogin(active, event.loginResult.reason) : '';
          active.summary.loginResult = { status, reason };
          this.log(active, status === 'submitted' ? (active.summary.runningAt ? '已重新登录，继续探索应用。' : '已在启动阶段填入账号密码完成登录，开始探索应用。')
            : status === 'skipped' ? `启动时${reason ? `${reason}，跳过自动登录` : '已登录，跳过自动登录'}。`
            : status === 'error' || status === 'failed' ? reason.includes('应用未在前台')
              ? `被测应用未在前台，已停止探索：${reason}。请检查应用是否启动成功或发生崩溃`
              : `自动登录未完成，已停止探索，避免在登录页面执行随机操作：${reason || '未知错误'}`
            : `未能完成自动登录（${reason || '未发现登录页'}），继续探索应用。`);
          this.publish(active);
        }
        if (active.summary.options.exerciseCrud && event.crudAbandon && typeof event.crudAbandon.phase === 'string') {
          active.summary.crudAbandon = event.crudAbandon;
          this.log(active, `${formatCrudAbandon(event.crudAbandon)}。已完成的步骤仍会保存到报告。`);
          this.publish(active);
        }
        if (active.designs && event.screen) this.matchScreen(active, event.screen);
        if (active.designs && event.sampleError === true) this.log(active, '未能采集本次 Figma 匹配截图，将在后续事件重试。');
        if (active.summary.options.exploratory && Number.isSafeInteger(event.observedScreens) && Number.isSafeInteger(event.eventsWithoutNewScreen)) {
          active.summary.observedScreens = event.observedScreens;
          active.summary.eventsWithoutNewScreen = event.eventsWithoutNewScreen;
          if (event.endReason === 'time' || (!active.designs && event.endReason === 'coverage') ||
              (event.endReason === 'figma' && active.coverageComplete)) active.summary.endReason = event.endReason;
          if (active.designs && !event.endReason && event.eventsWithoutNewScreen === active.summary.options.explorationStillEvents) {
            this.log(active, `连续 ${event.eventsWithoutNewScreen} 个事件未发现新界面，继续检查清单中尚未确认的 Figma 目标。`);
          }
          this.notify({ session: this.publicSummary(active.summary) });
        }
        if (event.phase === 'finished') active.engineFinished = true;
        if (event.phase === 'login' && !active.stopRequested) {
          active.onPhase?.('login');
          this.log(active, '正在自动登录被测应用…');
        }
        if (event.phase === 'running' && !active.stopRequested) {
          active.summary.status = 'running';
          active.summary.runningAt ||= new Date().toISOString();
          active.lastStepAt = Date.now();
          if (active.summary.options.monitorPerformance && !active.summary.performanceId) {
            const session = this.monitor.start({ id: active.summary.deviceId, label: active.summary.deviceLabel, state: 'device' }, active.summary.packageName);
            active.summary.performanceId = session.id;
          }
          this.publish(active);
          active.onPhase?.('running');
        }
      } catch (error: any) { this.log(active, `引擎状态读取失败：${error.message}`); }
      return;
    }
    if (line.includes('Exploration time up (--running-minutes).') && active.summary.endReason === 'figma') {
      this.log(active, '已覆盖全部 Figma 设计目标，正在保存报告。');
    } else if (active.summary.endReason === 'coverage' && line.includes('Exploration time up (--running-minutes).')) {
      this.log(active, `连续 ${active.summary.eventsWithoutNewScreen} 个事件未发现新的页面或弹窗结构，正在保存报告。`);
    } else this.log(active, line);
    const steps = parseStabilityLog(line).steps;
    if (steps > active.summary.steps) { active.summary.steps = steps; active.lastStepAt = Date.now(); }
  }
  private matchScreen(active: Active, screen: ExplorationScreen) {
    if (!Number.isSafeInteger(screen.id) || screen.id < 1 || !Number.isSafeInteger(screen.event) || screen.event < 0 ||
        !Array.isArray(screen.texts) || !Array.isArray(screen.regions)) return;
    const designs = active.designs!;
    active.coverageWork = (active.coverageWork || Promise.resolve()).then(async () => {
      const { progress, changed } = await designs.sample(screen);
      active.summary.figmaCoverage = progress;
      if (changed.length) {
        designs.persist();
        for (const item of changed) this.log(active, `Figma ${item.status === 'covered' ? '已覆盖' : '待确认'}：${item.name} · 事件 ${screen.event}`);
        this.publish(active);
      }
      if (!active.coverageComplete && progress.covered === progress.total && !active.stopRequested && !active.engineFinished) {
        fs.writeFileSync(path.join(this.folder(active.summary.id), 'FIGMA_COMPLETE'), '');
        active.coverageComplete = true;
      }
    }).catch(() => this.log(active, 'Figma 截图匹配未完成，将在后续事件重试。'));
  }
  private log(active: Active, text: string) {
    const clean = this.redactLogin(active, text.replace(/\x1b\[[0-9;]*m/g, '')).slice(0, 12000);
    if (!clean.trim()) return;
    fs.appendFileSync(path.join(this.folder(active.summary.id), 'execution.log'), clean + '\n', 'utf8');
    active.logs.push(clean); if (active.logs.length > 400) active.logs.splice(0, active.logs.length - 400);
    this.notify({ session: this.publicSummary(active.summary), logs: [clean] });
  }
  private redactLogin(active: Active, text: string) {
    return active.login ? redact(text, [active.login.password, active.login.username]) : text;
  }
  private poll(active: Active) {
    try {
      const summary = active.summary, directory = path.join(this.folder(summary.id), `res_${summary.id}`);
      const log = path.join(directory, `fastbot_${summary.id}.log`);
      if (fs.existsSync(log)) {
        const size = fs.statSync(log).size;
        if (size > active.logOffset) {
          const count = Math.min(size - active.logOffset, 512 * 1024); const buffer = Buffer.alloc(count);
          const fd = fs.openSync(log, 'r'); try { fs.readSync(fd, buffer, 0, count, active.logOffset); } finally { fs.closeSync(fd); }
          active.logOffset += count;
          active.outputTail += buffer.toString('utf8');
          const lines = active.outputTail.split(/\r?\n/); active.outputTail = lines.pop()!.slice(-16000);
          for (const line of lines) {
            const parsed = parseStabilityLog(line);
            if ((parsed.crashes > 0 && !/App appears/.test(line)) || parsed.crashes > summary.crashCount) active.onIssue?.('应用崩溃');
            if ((parsed.anrs > 0 && !/App appears/.test(line)) || parsed.anrs > summary.anrCount) active.onIssue?.('应用无响应（ANR）');
            if (/App appears/.test(line)) { summary.crashCount = Math.max(summary.crashCount, parsed.crashes); summary.anrCount = Math.max(summary.anrCount, parsed.anrs); }
            else { summary.crashCount += parsed.crashes; summary.anrCount += parsed.anrs; }
            if (/ERROR|CRASH:|NOT RESPONDING|ANR in |App appears/.test(line)) this.log(active, line);
          }
        }
      }
      const result = path.join(directory, `result_${summary.id}.json`);
      if (fs.existsSync(result)) {
        try {
          const values = Object.values(JSON.parse(fs.readFileSync(result, 'utf8'))) as { executed?: number; fail?: number; error?: number }[];
          summary.ruleExecutions = values.reduce((sum, item) => sum + (Number(item.executed) || 0), 0);
          const failures = values.reduce((sum, item) => sum + (Number(item.fail) || 0), 0);
          const errors = values.reduce((sum, item) => sum + (Number(item.error) || 0), 0);
          summary.ruleFailures = failures;
          summary.ruleErrors = errors;
        } catch { /* Kea2 may be writing this file; retry on the next tick. */ }
      }
      this.publish(active);
      if (active.summary.status === 'running' && Date.now() - active.lastStepAt > this.stallMs && Date.now() - active.lastHealthAt > this.stallMs) void this.checkHealth(active);
    } catch (error: any) { this.log(active, `读取测试进度失败：${error.message}`); }
  }
  private async cleanDevice(active: Active) {
    const id = active.summary.id;
    const identity = (text: string) => {
      const match = text.trim().match(/^(\d+)\s+\(.*\)\s+(.+)$/);
      const start = match?.[2].split(/\s+/)[19];
      return match && start && /^\d+$/.test(start) ? { pid: match[1], start } : undefined;
    };
    const recorded = identity(await this.command(this.adbPath, ['-s', active.summary.deviceId, 'shell', `cat /sdcard/.androider-stability/${id}/native.stat 2>/dev/null || true`], 6000));
    if (recorded) {
      const current = identity(await this.command(this.adbPath, ['-s', active.summary.deviceId, 'shell', `cat /proc/${recorded.pid}/stat 2>/dev/null || true`], 6000));
      if (current?.pid === recorded.pid && current.start === recorded.start) await this.command(this.adbPath, ['-s', active.summary.deviceId, 'shell', 'kill', '-9', recorded.pid], 6000);
      return;
    }
    // Compatibility with a session started by an older bridge which preserved argv.
    const output = await this.command(this.adbPath, ['-s', active.summary.deviceId, 'shell', 'ps', '-A', '-o', 'PID,ARGS'], 6000);
    const owned = output.split(/\r?\n/).filter(line => line.includes('com.android.commands.monkey') && line.includes(`/sdcard/.androider-stability/${id}/output_${id}`));
    for (const line of owned) {
      const pid = line.trim().match(/^(\d+)\s/)?.[1];
      if (pid) await this.command(this.adbPath, ['-s', active.summary.deviceId, 'shell', 'kill', pid], 6000);
    }
  }
  private async checkHealth(active: Active) {
    if (this.current !== active || active.stopRequested || active.finishing || active.checkingHealth) return;
    active.checkingHealth = true; active.lastHealthAt = Date.now();
    try {
      await this.command(this.adbPath, ['-s', active.summary.deviceId, 'shell', 'echo', 'ANDROIDER_HEALTH'], 5000);
    } catch (cause: any) {
      if (this.current === active && !active.stopRequested && !active.finishing) {
        active.cleanupError = `设备连接无响应，测试已中断：${cause.message}`;
        this.log(active, active.cleanupError);
        void this.stop(active.summary.id);
      }
    } finally { active.checkingHealth = false; }
  }
  private cleanup(active: Active) {
    return active.cleanup ||= this.cleanDevice(active).catch((cause: any) => {
      active.cleanupError ||= `清理测试进程失败：${cause.message}`;
      this.log(active, `设备清理未完成：${cause.message}`);
    });
  }
  private async forceStop(active: Active) {
    if (this.current !== active || active.finishing) return;
    const cleanup = this.cleanup(active);
    if (active.child?.pid && active.child.exitCode === null) {
      await new Promise<void>(resolve => execFile('taskkill.exe', ['/PID', String(active.child!.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => resolve()));
    }
    await cleanup;
  }
  private async finish(active: Active, status: StabilitySummary['status'], error?: string) {
    if (active.finishing) return;
    active.finishing = true; clearInterval(active.timer); clearTimeout(active.deadline);
    if (active.child) await this.cleanup(active);
    error ||= active.cleanupError;
    if (error) error = this.redactLogin(active, error);
    this.monitor.stopActive();
    const summary = active.summary;
    summary.status = error ? 'failed' : status; summary.finishedAt = new Date().toISOString();
    if (summary.options.exploratory && summary.status === 'stopped' && !summary.endReason) summary.endReason = 'manual';
    if (error) summary.error = error;
    summary.nativeReportReady = fs.existsSync(path.join(this.folder(summary.id), `res_${summary.id}`, 'bug_report.html'));
    this.log(active, summary.status === 'completed' ? '测试已完成，报告已保存。' : summary.status === 'stopped' ? '测试已停止，已有结果已保存。' : `测试结束：${error || status}`);
    this.report(summary); this.save(summary); this.current = undefined;
    this.notify({ session: this.publicSummary(summary) });
  }
  private publish(active: Active) { this.save(active.summary); this.notify({ session: this.publicSummary(active.summary) }); }
  private save(summary: StabilitySummary) {
    const file = path.join(this.directory, summary.id, 'session.json');
    atomicWrite(file, JSON.stringify(summary));
  }
  private tail(file: string) {
    if (!fs.existsSync(file)) return '';
    const size = fs.statSync(file).size, count = Math.min(size, 256 * 1024), buffer = Buffer.alloc(count);
    const fd = fs.openSync(file, 'r'); try { fs.readSync(fd, buffer, 0, count, size - count); } finally { fs.closeSync(fd); }
    return buffer.toString('utf8');
  }
  private report(summary: StabilitySummary) {
    summary.reportReady = true;
    const native = path.join(this.directory, summary.id, `res_${summary.id}`, 'bug_report.html');
    summary.nativeReportReady = fs.existsSync(native);
    const labels = { starting: '准备中', running: '测试中', stopping: '停止中', completed: '已完成', stopped: '已停止', failed: '执行失败', interrupted: '已中断' };
    const findings = summary.crashCount + summary.anrCount + summary.ruleFailures + summary.ruleErrors > 0 || [1, 2, 3].includes(summary.exitCode ?? 0);
    const title = summary.status === 'completed' ? findings ? '发现异常' : '本次未发现异常' : labels[summary.status];
    const testName = summary.options.exploratory ? '探索测试' : '稳定性测试';
    const rows = { '应用包名': summary.packageName, '设备': `${summary.deviceLabel} · ${summary.deviceId}`, '测试引擎': `Kea2 ${summary.engineVersion}`, '开始时间': summary.startedAt, '结束时间': summary.finishedAt || '', ...(summary.options.exploratory ? {} : { '配置时长': `${summary.options.minutes} 分钟` }), '操作间隔': `${summary.options.throttleMs} ms`, '事件上限': summary.options.maxEvents || '不限', '逐步截图': summary.options.takeScreenshots ? '开启' : '关闭', '已发送探索事件': summary.steps, '崩溃': summary.crashCount, 'ANR': summary.anrCount, '规则执行': summary.ruleExecutions, '规则断言失败': summary.ruleFailures, '规则执行错误': summary.ruleErrors, '规则脚本': summary.options.script?.name || '未启用，仅探索稳定性', '应用内约束纠正': summary.inAppGuardCount ?? 0, '执行错误': summary.error || '无', ...(summary.options.exploratory ? {} : { '性能采集错误': summary.performanceError || '无' }) };
    const samples = summary.performanceId ? this.monitor.read(summary.performanceId).samples : [];
    if (summary.options.explorationStillEvents !== undefined) Object.assign(rows, {
      '配置时长': summary.options.minutes ? `${summary.options.minutes} 分钟` : '不限',
      '已发现界面结构': summary.observedScreens ?? 0,
      '连续未发现新界面的事件': summary.eventsWithoutNewScreen ?? 0,
      '结束原因': summary.endReason ? explorationEndLabels[summary.endReason] : labels[summary.status]
    });
    if (summary.figmaCoverage) {
      const coverage = summary.figmaCoverage;
      Object.assign(rows, {
        'Figma 设计覆盖': `已覆盖 ${coverage.covered}/${coverage.total} · 未覆盖 ${coverage.pending} · 待确认 ${coverage.review} · 设计图不可用 ${coverage.unavailable}`
      });
    }
    if (summary.options.exerciseCrud) {
      Object.assign(rows, { '业务操作验证': formatExplorationCrud(summary.crudSteps) });
      if (summary.crudAbandon) Object.assign(rows, { '业务操作引导说明': formatCrudAbandon(summary.crudAbandon) });
    }
    const directory = path.join(this.directory, summary.id);
    const coverageReport = summary.options.figmaLink ? figmaCoverageReport(directory, escape) : '';
    if (samples.length) fs.writeFileSync(path.join(this.directory, summary.id, 'performance.json'), JSON.stringify(samples));
    fs.writeFileSync(path.join(this.directory, summary.id, 'index.html'), `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self'"><title>${testName}报告</title><style>body{font:14px 'Microsoft YaHei',sans-serif;max-width:1000px;margin:48px auto;color:#40374d;padding:20px}h1{color:#7354d8}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:12px;border-bottom:1px solid #eee}th{width:170px}pre{white-space:pre-wrap;background:#f8f5fc;padding:20px;overflow-wrap:anywhere}a{color:#7354d8}p{line-height:1.8}</style><h1>${testName} · ${escape(title)}</h1><p>结果仅覆盖本次实际探索到的状态。${summary.options.script ? '规则未触发时不代表业务检查通过。' : '本次没有配置业务断言。'}</p><table>${Object.entries(rows).map(([key, value]) => `<tr><th>${escape(key)}</th><td>${escape(value)}</td></tr>`).join('')}</table><p>${summary.nativeReportReady ? `<a href="res_${summary.id}/bug_report.html">打开 Kea2 原生报告</a> · ` : ''}<a href="execution.log">执行日志</a>${samples.length ? ' · <a href="performance.json">性能采样数据</a>' : ''}</p>${coverageReport}<h2>最近执行日志</h2><pre>${escape(this.tail(path.join(this.directory, summary.id, 'execution.log')))}</pre></html>`, 'utf8');
  }
}
